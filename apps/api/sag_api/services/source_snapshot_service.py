from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import delete, exists, func, select, update
from sqlalchemy import inspect as sa_inspect
from sqlalchemy.ext.asyncio import AsyncSession

from sag_api.core.config import settings
from sag_api.core.errors import ConflictError, NotFoundError, ValidationError
from sag_api.db.base import new_id
from sag_api.db.models import Document, Job, OctxTransfer, Source, SourceSnapshot
from sag_api.enums import (
    DocumentStatus,
    JobStatus,
    JobType,
    OctxTransferDirection,
    OctxTransferStatus,
    SourceSnapshotStatus,
    SourceStatus,
)
from sag_api.jobs import JobQueue
from sag_api.schemas.source_snapshot import (
    SourceSnapshotCreateRequest,
    SourceSnapshotDocumentSummary,
    SourceSnapshotEmbeddingSummary,
    SourceSnapshotListOut,
    SourceSnapshotOperationOut,
    SourceSnapshotOut,
    SourceSnapshotRestoreRequest,
    SourceSnapshotSummaryOut,
    SourceSnapshotUpdateRequest,
)
from sag_api.services.knowledge_bundle_export import (
    TRANSFER_KIND,
    create_export_transfer,
    default_knowledge_bundle_storage,
)
from sag_api.services.source_snapshot_storage import (
    PublishedSnapshotArchive,
    SourceSnapshotStorage,
    default_source_snapshot_storage,
)

log = logging.getLogger(__name__)

_TERMINAL_TRANSFER_STATUSES = frozenset({
    OctxTransferStatus.READY,
    OctxTransferStatus.FAILED,
    OctxTransferStatus.CANCELLED,
    OctxTransferStatus.EXPIRED,
})
_BLOCKING_DOC_STATUSES = (
    DocumentStatus.PENDING,
    DocumentStatus.LOADING,
    DocumentStatus.EXTRACTING,
    DocumentStatus.PAUSING,
    DocumentStatus.DELETING,
)


def _sync_loaded_source_attrs(
    session: AsyncSession, source_id: str, updates: dict[str, Any]
) -> None:
    """Update already-loaded attributes on an in-session Source without lazy I/O."""
    loaded = session.identity_map.get((Source, (source_id,), None))
    if loaded is None:
        return
    state = sa_inspect(loaded)
    unloaded = state.unloaded
    for attr, value in updates.items():
        if attr not in unloaded:
            state.dict[attr] = value


async def invalidate_source_snapshot(session: AsyncSession, source_id: str) -> None:
    """Clear active snapshot link and bump snapshot_revision for a source."""
    await session.execute(
        update(Source)
        .where(Source.id == source_id)
        .values(
            active_snapshot_id=None,
            snapshot_revision=Source.snapshot_revision + 1,
        )
        .execution_options(synchronize_session=False)
    )
    loaded = session.identity_map.get((Source, (source_id,), None))
    if loaded is not None:
        state = sa_inspect(loaded)
        updates: dict[str, Any] = {"active_snapshot_id": None}
        if "snapshot_revision" not in state.unloaded:
            updates["snapshot_revision"] = int(state.dict.get("snapshot_revision") or 0) + 1
        _sync_loaded_source_attrs(session, source_id, updates)


async def release_snapshot_operation(
    session: AsyncSession,
    source_id: str,
    transfer_id: str,
) -> None:
    """Release the durable source-level snapshot operation reservation via CAS."""
    result = await session.execute(
        update(Source)
        .where(
            Source.id == source_id,
            Source.active_snapshot_op_transfer_id == transfer_id,
        )
        .values(
            active_snapshot_op_kind=None,
            active_snapshot_op_transfer_id=None,
            active_snapshot_op_snapshot_id=None,
        )
        .execution_options(synchronize_session=False)
    )
    if result.rowcount == 1:
        _sync_loaded_source_attrs(
            session,
            source_id,
            {
                "active_snapshot_op_kind": None,
                "active_snapshot_op_transfer_id": None,
                "active_snapshot_op_snapshot_id": None,
            },
        )


def build_snapshot_summary(
    *,
    source_metadata: dict[str, Any],
    profile: dict[str, Any] | None,
    counts: dict[str, Any] | None,
    excluded_document_count: int = 0,
    include_originals: bool = True,
) -> dict[str, Any]:
    """Build normalized auto-generated snapshot metadata from exported bundle data."""
    docs_raw = source_metadata.get("documents") or []
    documents: list[dict[str, Any]] = []
    extraction_set: set[str] = set()
    for doc in docs_raw:
        if not isinstance(doc, dict):
            continue
        documents.append(
            {
                "id": str(doc.get("id") or ""),
                "filename": str(doc.get("filename") or ""),
                "size_bytes": int(doc.get("size_bytes") or 0),
                "chunk_count": int(doc.get("chunk_count") or 0),
                "event_count": int(doc.get("event_count") or 0),
            }
        )
        em = doc.get("extraction_model")
        if isinstance(em, dict) and em.get("model"):
            extraction_set.add(str(em["model"]))

    profile = profile if isinstance(profile, dict) else {}
    for item in profile.get("extraction_models") or []:
        if isinstance(item, dict) and item.get("model"):
            extraction_set.add(str(item["model"]))
    single_em = profile.get("extraction_model")
    if isinstance(single_em, dict) and single_em.get("model"):
        extraction_set.add(str(single_em["model"]))

    embedding_raw = profile.get("embedding_model")
    embedding_model: dict[str, Any] | None = None
    if isinstance(embedding_raw, dict) and embedding_raw.get("model"):
        dims = embedding_raw.get("dimensions")
        embedding_model = {
            "model": str(embedding_raw["model"]),
            "dimensions": int(dims) if isinstance(dims, int) and dims > 0 else None,
            "provider": str(embedding_raw["provider"]) if embedding_raw.get("provider") else None,
        }

    counts = counts if isinstance(counts, dict) else {}
    doc_count = int(counts.get("documents") or len(documents))
    chunk_count = int(counts.get("chunks") or sum(d["chunk_count"] for d in documents))
    event_count = int(counts.get("events") or sum(d["event_count"] for d in documents))
    return {
        "source_name": str(source_metadata.get("name") or ""),
        "document_count": doc_count,
        "chunk_count": chunk_count,
        "event_count": event_count,
        "excluded_document_count": max(0, int(excluded_document_count)),
        "documents": documents,
        "extraction_models": sorted(extraction_set),
        "embedding_model": embedding_model,
        "vectors_included": bool(profile.get("vectors_included", False)),
        "originals_included": bool(include_originals),
    }


async def finalize_snapshot_export(
    session: AsyncSession,
    transfer: OctxTransfer,
    *,
    published: PublishedSnapshotArchive,
    summary: dict[str, Any],
    vectors_included: bool,
    captured_revision: int | None,
) -> None:
    """Persist snapshot READY state, conditionally activate, and release reservation.

    Called inside `_complete_export()` transaction so snapshot publication,
    conditional activation, and reservation release commit atomically.
    """
    checkpoint = dict(transfer.checkpoint or {})
    snapshot_id = checkpoint.get("source_snapshot_id")
    if not isinstance(snapshot_id, str) or not snapshot_id:
        return
    snapshot = await session.get(SourceSnapshot, snapshot_id)
    if snapshot is None:
        if transfer.target_source_id:
            await release_snapshot_operation(session, transfer.target_source_id, transfer.id)
        return

    snapshot.status = SourceSnapshotStatus.READY
    snapshot.archive_key = published.archive_key
    snapshot.size_bytes = published.size_bytes
    snapshot.package_digest = published.package_digest
    snapshot.vectors_included = bool(vectors_included)
    snapshot.summary = summary
    snapshot.error = None

    if captured_revision is not None:
        result = await session.execute(
            update(Source)
            .where(
                Source.id == snapshot.source_id,
                Source.snapshot_revision == captured_revision,
                Source.status.notin_([SourceStatus.DELETING, SourceStatus.DELETE_FAILED]),
            )
            .values(active_snapshot_id=snapshot.id)
            .execution_options(synchronize_session=False)
        )
        if result.rowcount == 1:
            _sync_loaded_source_attrs(session, snapshot.source_id, {"active_snapshot_id": snapshot.id})

    await release_snapshot_operation(session, snapshot.source_id, transfer.id)


async def reconcile_snapshot_for_transfer(
    session: AsyncSession,
    transfer: OctxTransfer,
) -> None:
    """Reconcile snapshot & reservation state when a transfer reaches a terminal state."""
    if transfer.status not in _TERMINAL_TRANSFER_STATUSES:
        return
    checkpoint = dict(transfer.checkpoint or {})
    snapshot_id = checkpoint.get("source_snapshot_id")
    if isinstance(snapshot_id, str) and snapshot_id:
        snapshot = await session.get(SourceSnapshot, snapshot_id)
        if snapshot is not None:
            if (
                transfer.status in {
                    OctxTransferStatus.FAILED,
                    OctxTransferStatus.CANCELLED,
                    OctxTransferStatus.EXPIRED,
                }
                and snapshot.status is SourceSnapshotStatus.CREATING
            ):
                snapshot.status = SourceSnapshotStatus.FAILED
                snapshot.error = transfer.error or {
                    "code": transfer.status.value,
                    "message": "快照创建未完成",
                }
            await release_snapshot_operation(session, snapshot.source_id, transfer.id)
        elif transfer.target_source_id:
            await release_snapshot_operation(session, transfer.target_source_id, transfer.id)

    restore_meta = checkpoint.get("snapshot_restore")
    if isinstance(restore_meta, dict):
        target_source_id = restore_meta.get("target_source_id")
        if isinstance(target_source_id, str) and target_source_id:
            # Restore failure/cancellation keeps snapshot READY and preserves previous active_snapshot_id.
            await release_snapshot_operation(session, target_source_id, transfer.id)


async def reconcile_source_snapshot_state(
    session: AsyncSession,
    source: Source,
    *,
    storage: SourceSnapshotStorage | None = None,
) -> bool:
    """Reconcile abandoned operations, CREATING snapshots, and orphan files."""
    changed = False
    storage = storage or default_source_snapshot_storage()
    source_id = source.id
    orphan_keys_to_delete: list[str] = []

    observed_op_transfer_id = source.active_snapshot_op_transfer_id
    if observed_op_transfer_id:
        transfer = await session.get(OctxTransfer, observed_op_transfer_id)
        if transfer is None or transfer.status in _TERMINAL_TRANSFER_STATUSES:
            if transfer is not None:
                await reconcile_snapshot_for_transfer(session, transfer)
            else:
                await release_snapshot_operation(session, source_id, observed_op_transfer_id)
            changed = True
        elif (
            transfer.status is OctxTransferStatus.DECISION_REQUIRED
            and isinstance((transfer.checkpoint or {}).get("snapshot_restore"), dict)
        ):
            active_preflight = await session.scalar(
                select(Job.id)
                .where(
                    Job.type == JobType.OCTX_PREFLIGHT,
                    Job.source_id == source_id,
                    Job.status.in_([JobStatus.QUEUED, JobStatus.RUNNING]),
                )
                .limit(1)
            )
            if active_preflight is None:
                transfer.status = OctxTransferStatus.FAILED
                transfer.error = {
                    "code": "abandoned_preflight",
                    "message": "快照切换在校验后意外中断，请重新发起切换",
                }
                await release_snapshot_operation(session, source_id, observed_op_transfer_id)
                changed = True

    creating = list(
        (
            await session.scalars(
                select(SourceSnapshot).where(
                    SourceSnapshot.source_id == source_id,
                    SourceSnapshot.status == SourceSnapshotStatus.CREATING,
                )
            )
        ).all()
    )
    for snapshot in creating:
        transfer = (
            await session.get(OctxTransfer, snapshot.export_transfer_id)
            if snapshot.export_transfer_id
            else None
        )
        if transfer is None or transfer.status in {
            OctxTransferStatus.FAILED,
            OctxTransferStatus.CANCELLED,
            OctxTransferStatus.EXPIRED,
        }:
            snapshot.status = SourceSnapshotStatus.FAILED
            snapshot.error = (
                transfer.error
                if transfer is not None and transfer.error
                else {"code": "abandoned", "message": "快照创建任务已终止"}
            )
            if snapshot.export_transfer_id:
                await release_snapshot_operation(session, source_id, snapshot.export_transfer_id)
            orphan_keys_to_delete.append(storage.archive_key(source_id, snapshot.id))
            changed = True

    observed_active_id = source.active_snapshot_id
    if observed_active_id:
        active = await session.get(SourceSnapshot, observed_active_id)
        if (
            active is None
            or active.source_id != source_id
            or active.status is not SourceSnapshotStatus.READY
            or not storage.exists(active.archive_key)
        ):
            cleared = await session.execute(
                update(Source)
                .where(Source.id == source_id, Source.active_snapshot_id == observed_active_id)
                .values(active_snapshot_id=None)
                .execution_options(synchronize_session=False)
            )
            if cleared.rowcount == 1:
                _sync_loaded_source_attrs(session, source_id, {"active_snapshot_id": None})
                changed = True

    if changed:
        await session.commit()
        await session.refresh(source)

    for key in orphan_keys_to_delete:
        try:
            await asyncio.to_thread(storage.delete_archive, key)
        except Exception:
            log.warning("failed to remove orphan snapshot archive key=%s", key, exc_info=True)
    try:
        await asyncio.to_thread(storage.cleanup_orphan_temps, source_id)
    except Exception:
        log.warning("failed to clean orphan temp files source=%s", source_id, exc_info=True)
    return changed


def _serialize_summary(raw: dict[str, Any] | None) -> SourceSnapshotSummaryOut:
    data = raw if isinstance(raw, dict) else {}
    docs = [
        SourceSnapshotDocumentSummary(
            id=str(item.get("id") or ""),
            filename=str(item.get("filename") or ""),
            size_bytes=int(item.get("size_bytes") or 0),
            chunk_count=int(item.get("chunk_count") or 0),
            event_count=int(item.get("event_count") or 0),
        )
        for item in (data.get("documents") or [])
        if isinstance(item, dict)
    ]
    emb_raw = data.get("embedding_model")
    embedding_model = (
        SourceSnapshotEmbeddingSummary(
            model=emb_raw.get("model"),
            dimensions=emb_raw.get("dimensions"),
            provider=emb_raw.get("provider"),
        )
        if isinstance(emb_raw, dict) and emb_raw.get("model")
        else None
    )
    return SourceSnapshotSummaryOut(
        source_name=str(data.get("source_name") or ""),
        document_count=int(data.get("document_count") or len(docs)),
        chunk_count=int(data.get("chunk_count") or 0),
        event_count=int(data.get("event_count") or 0),
        excluded_document_count=int(data.get("excluded_document_count") or 0),
        documents=docs,
        extraction_models=[str(m) for m in (data.get("extraction_models") or []) if m],
        embedding_model=embedding_model,
        vectors_included=bool(data.get("vectors_included", False)),
        originals_included=bool(data.get("originals_included", True)),
    )


def _to_snapshot_out(snapshot: SourceSnapshot, *, active_snapshot_id: str | None) -> SourceSnapshotOut:
    return SourceSnapshotOut(
        id=snapshot.id,
        source_id=snapshot.source_id,
        status=snapshot.status,
        is_active=(
            snapshot.status is SourceSnapshotStatus.READY
            and active_snapshot_id == snapshot.id
        ),
        note=snapshot.note or "",
        include_originals=bool(snapshot.include_originals),
        include_vectors=bool(snapshot.include_vectors),
        vectors_included=bool(snapshot.vectors_included),
        size_bytes=int(snapshot.size_bytes or 0),
        package_digest=snapshot.package_digest,
        summary=_serialize_summary(snapshot.summary),
        export_transfer_id=snapshot.export_transfer_id,
        error=snapshot.error,
        created_at=snapshot.created_at,
        updated_at=snapshot.updated_at,
    )


async def _document_state_counts(session: AsyncSession, source_id: str) -> tuple[int, int, int]:
    """Return (ready_count, excluded_non_ready_count, processing_count)."""
    rows = list(
        (
            await session.execute(
                select(Document.status, Document.sag_source_id)
                .where(Document.source_id == source_id, Document.is_active.is_(True))
            )
        ).all()
    )
    ready = 0
    excluded = 0
    processing = 0
    for status, sag_source_id in rows:
        if status is DocumentStatus.READY and sag_source_id is not None:
            ready += 1
        else:
            excluded += 1
            if status in _BLOCKING_DOC_STATUSES:
                processing += 1
    return ready, excluded, processing


async def _active_operation_out(
    session: AsyncSession, source: Source
) -> SourceSnapshotOperationOut | None:
    if (
        not source.active_snapshot_op_kind
        or not source.active_snapshot_op_transfer_id
        or not source.active_snapshot_op_snapshot_id
    ):
        return None
    transfer = await session.get(OctxTransfer, source.active_snapshot_op_transfer_id)
    if transfer is None:
        return None
    progress_detail = (transfer.checkpoint or {}).get("progress_detail") or {}
    phase = progress_detail.get("phase") if isinstance(progress_detail, dict) else None
    kind = "restore" if source.active_snapshot_op_kind == "restore" else "create"
    return SourceSnapshotOperationOut(
        kind=kind,
        snapshot_id=source.active_snapshot_op_snapshot_id,
        transfer_id=transfer.id,
        status=transfer.status.value,
        progress=float(transfer.progress or 0.0),
        phase=str(phase) if phase else None,
        error=transfer.error,
    )


async def _last_operation_out(
    session: AsyncSession, source_id: str
) -> SourceSnapshotOperationOut | None:
    recent = list(
        (
            await session.scalars(
                select(OctxTransfer)
                .where(OctxTransfer.target_source_id == source_id)
                .order_by(OctxTransfer.created_at.desc(), OctxTransfer.id.desc())
                .limit(10)
            )
        ).all()
    )
    for transfer in recent:
        cp = transfer.checkpoint or {}
        if isinstance(cp.get("snapshot_restore"), dict):
            snap_id = str(cp["snapshot_restore"].get("snapshot_id") or "")
            kind: Any = "restore"
        elif isinstance(cp.get("source_snapshot_id"), str) and cp["source_snapshot_id"]:
            snap_id = str(cp["source_snapshot_id"])
            kind = "create"
        else:
            continue
        progress_detail = cp.get("progress_detail") or {}
        phase = progress_detail.get("phase") if isinstance(progress_detail, dict) else None
        return SourceSnapshotOperationOut(
            kind=kind,
            snapshot_id=snap_id,
            transfer_id=transfer.id,
            status=transfer.status.value,
            progress=float(transfer.progress or 0.0),
            phase=str(phase) if phase else None,
            error=transfer.error,
        )
    return None


async def _require_source(session: AsyncSession, source_id: str) -> Source:
    source = await session.get(Source, source_id, populate_existing=True)
    if source is None:
        raise NotFoundError("信源不存在")
    if source.is_deleting:
        raise ConflictError("信源正在删除中，无法执行快照操作")
    return source


async def list_source_snapshots(
    session: AsyncSession,
    source_id: str,
    *,
    storage: SourceSnapshotStorage | None = None,
) -> SourceSnapshotListOut:
    source = await _require_source(session, source_id)
    await reconcile_source_snapshot_state(session, source, storage=storage)
    snapshots = list(
        (
            await session.scalars(
                select(SourceSnapshot)
                .where(SourceSnapshot.source_id == source.id)
                .order_by(SourceSnapshot.created_at.desc(), SourceSnapshot.id.desc())
            )
        ).all()
    )
    ready_count, excluded_count, processing_count = await _document_state_counts(session, source.id)
    active_op = await _active_operation_out(session, source)
    last_op = None if active_op is not None else await _last_operation_out(session, source.id)
    total_size = sum(int(item.size_bytes or 0) for item in snapshots if item.status is SourceSnapshotStatus.READY)
    return SourceSnapshotListOut(
        source_id=source.id,
        snapshot_revision=int(source.snapshot_revision or 0),
        active_snapshot_id=source.active_snapshot_id,
        active_operation=active_op,
        last_operation=last_op,
        ready_document_count=ready_count,
        excluded_document_count=excluded_count,
        processing_document_count=processing_count,
        total_size_bytes=total_size,
        snapshots=[
            _to_snapshot_out(item, active_snapshot_id=source.active_snapshot_id)
            for item in snapshots
        ],
    )


async def create_source_snapshot(
    session: AsyncSession,
    source_id: str,
    request: SourceSnapshotCreateRequest,
    *,
    job_queue: JobQueue,
    requested_by_user_id: str | None = None,
    storage: SourceSnapshotStorage | None = None,
) -> SourceSnapshotOut:
    source = await _require_source(session, source_id)
    await reconcile_source_snapshot_state(session, source, storage=storage)

    ready_count, excluded_count, processing_count = await _document_state_counts(session, source.id)
    if processing_count > 0:
        raise ConflictError("当前有文档正在处理或删除中，请等待完成后再创建快照")
    if ready_count == 0:
        raise ConflictError("当前信源没有已就绪的文档，无法创建快照")

    snapshot_id = new_id()
    transfer_id = new_id()

    reserved = await session.execute(
        update(Source)
        .where(
            Source.id == source.id,
            Source.active_snapshot_op_transfer_id.is_(None),
            Source.status.notin_([SourceStatus.DELETING, SourceStatus.DELETE_FAILED]),
        )
        .values(
            active_snapshot_op_kind="create",
            active_snapshot_op_transfer_id=transfer_id,
            active_snapshot_op_snapshot_id=snapshot_id,
        )
        .execution_options(synchronize_session=False)
    )
    if reserved.rowcount != 1:
        await session.rollback()
        raise ConflictError("当前信源已有快照创建或切换任务正在进行中，请稍候")

    snapshot = SourceSnapshot(
        id=snapshot_id,
        source_id=source.id,
        status=SourceSnapshotStatus.CREATING,
        note=request.note.strip(),
        include_originals=bool(request.include_originals),
        include_vectors=bool(request.include_vectors),
        vectors_included=False,
        export_transfer_id=transfer_id,
        summary={
            "source_name": source.name,
            "document_count": ready_count,
            "chunk_count": int(source.chunk_count or 0),
            "event_count": int(source.event_count or 0),
            "excluded_document_count": excluded_count,
            "documents": [],
            "extraction_models": [],
            "embedding_model": None,
            "vectors_included": False,
            "originals_included": bool(request.include_originals),
        },
    )
    session.add(snapshot)
    try:
        transfer, job = await create_export_transfer(
            session,
            source_ids=[source.id],
            all_sources=False,
            include_originals=bool(request.include_originals),
            include_vectors=bool(request.include_vectors),
            job_queue=job_queue,
            requested_by_user_id=requested_by_user_id,
            transfer_id=transfer_id,
            extra_checkpoint={
                "source_snapshot_id": snapshot_id,
                "excluded_document_count": excluded_count,
            },
            commit=False,
            return_job=True,
        )
        await session.commit()
    except BaseException:
        await session.rollback()
        raise

    await session.refresh(snapshot)
    await session.refresh(source)
    await job_queue.enqueue(job.id)
    return _to_snapshot_out(snapshot, active_snapshot_id=source.active_snapshot_id)


async def update_source_snapshot(
    session: AsyncSession,
    source_id: str,
    snapshot_id: str,
    request: SourceSnapshotUpdateRequest,
) -> SourceSnapshotOut:
    source = await _require_source(session, source_id)
    snapshot = await session.get(SourceSnapshot, snapshot_id)
    if snapshot is None or snapshot.source_id != source.id:
        raise NotFoundError("快照不存在")
    snapshot.note = request.note.strip()
    await session.commit()
    await session.refresh(snapshot)
    return _to_snapshot_out(snapshot, active_snapshot_id=source.active_snapshot_id)


async def delete_source_snapshot(
    session: AsyncSession,
    source_id: str,
    snapshot_id: str,
    *,
    storage: SourceSnapshotStorage | None = None,
) -> None:
    storage = storage or default_source_snapshot_storage()
    source = await _require_source(session, source_id)
    await reconcile_source_snapshot_state(session, source, storage=storage)
    snapshot = await session.get(SourceSnapshot, snapshot_id, populate_existing=True)
    if snapshot is None or snapshot.source_id != source.id:
        raise NotFoundError("快照不存在")

    archive_key = snapshot.archive_key or storage.archive_key(source.id, snapshot.id)
    # Atomic conditional delete serialized against restore reservation.
    deleted = await session.execute(
        delete(SourceSnapshot).where(
            SourceSnapshot.id == snapshot.id,
            SourceSnapshot.source_id == source.id,
            SourceSnapshot.status != SourceSnapshotStatus.CREATING,
            ~exists(
                select(Source.id).where(
                    Source.id == source.id,
                    Source.active_snapshot_op_snapshot_id == snapshot.id,
                )
            ),
        )
    )
    if deleted.rowcount != 1:
        await session.rollback()
        still_there = await session.get(SourceSnapshot, snapshot_id, populate_existing=True)
        if still_there is None or still_there.source_id != source_id:
            raise NotFoundError("快照不存在")
        raise ConflictError("该快照正在创建或切换中，无法删除")

    await session.execute(
        update(Source)
        .where(Source.id == source.id, Source.active_snapshot_id == snapshot_id)
        .values(active_snapshot_id=None)
        .execution_options(synchronize_session=False)
    )
    await session.commit()

    try:
        await asyncio.to_thread(storage.delete_archive, archive_key)
    except Exception:
        log.warning("failed to remove snapshot archive key=%s", archive_key, exc_info=True)


async def restore_source_snapshot(
    session: AsyncSession,
    source_id: str,
    snapshot_id: str,
    request: SourceSnapshotRestoreRequest,
    *,
    job_queue: JobQueue,
    requested_by_user_id: str,
    storage: SourceSnapshotStorage | None = None,
) -> SourceSnapshotOperationOut:
    if not requested_by_user_id:
        raise ValidationError("快照切换需要登录用户")
    storage = storage or default_source_snapshot_storage()
    bundle_storage = default_knowledge_bundle_storage()
    source = await _require_source(session, source_id)
    await reconcile_source_snapshot_state(session, source, storage=storage)

    _, _, processing_count = await _document_state_counts(session, source.id)
    if processing_count > 0:
        raise ConflictError("当前有文档正在处理或删除中，请等待完成后再切换快照")

    expected_revision = (
        int(request.expected_snapshot_revision)
        if request.expected_snapshot_revision is not None
        else int(source.snapshot_revision or 0)
    )
    if int(source.snapshot_revision or 0) != expected_revision:
        raise ConflictError("信源内容在确认后已发生变化，请刷新后重试")

    snapshot = await session.get(SourceSnapshot, snapshot_id, populate_existing=True)
    if snapshot is None or snapshot.source_id != source.id:
        raise NotFoundError("快照不存在")
    if snapshot.status is not SourceSnapshotStatus.READY or not snapshot.archive_key:
        raise ConflictError("仅已就绪的快照可执行切换")
    if not storage.exists(snapshot.archive_key):
        raise ConflictError("快照归档文件缺失，无法切换")

    transfer_id = new_id()
    # Stage and verify the ZIP outside any DB write transaction (SQLite-safe).
    stored = await asyncio.to_thread(
        storage.stage_for_import,
        snapshot.archive_key,
        bundle_storage=bundle_storage,
        transfer_id=transfer_id,
        expected_digest=snapshot.package_digest,
    )

    committed = False
    try:
        reserved = await session.execute(
            update(Source)
            .where(
                Source.id == source.id,
                Source.active_snapshot_op_transfer_id.is_(None),
                Source.snapshot_revision == expected_revision,
                Source.status.notin_([SourceStatus.DELETING, SourceStatus.DELETE_FAILED]),
                exists(
                    select(SourceSnapshot.id).where(
                        SourceSnapshot.id == snapshot.id,
                        SourceSnapshot.source_id == source.id,
                        SourceSnapshot.status == SourceSnapshotStatus.READY,
                    )
                ),
            )
            .values(
                active_snapshot_op_kind="restore",
                active_snapshot_op_transfer_id=transfer_id,
                active_snapshot_op_snapshot_id=snapshot.id,
            )
            .execution_options(synchronize_session=False)
        )
        if reserved.rowcount != 1:
            await session.rollback()
            fresh_source = await session.get(Source, source_id, populate_existing=True)
            fresh_snap = await session.get(SourceSnapshot, snapshot_id, populate_existing=True)
            if fresh_snap is None or fresh_snap.source_id != source_id:
                raise NotFoundError("快照不存在")
            if fresh_source is not None and int(fresh_source.snapshot_revision or 0) != expected_revision:
                raise ConflictError("信源内容在确认后已发生变化，请刷新后重试")
            raise ConflictError("当前信源已有快照创建或切换任务正在进行中，请稍候")

        transfer = OctxTransfer(
            id=transfer_id,
            direction=OctxTransferDirection.IMPORT,
            status=OctxTransferStatus.VALIDATING,
            target_source_id=source.id,
            progress=0.02,
            upload_sha256=stored.sha256,
            input_signature=stored.signature.to_dict(),
            staging_key=stored.key,
            checkpoint={
                "transfer_kind": TRANSFER_KIND,
                "requested_by_user_id": requested_by_user_id,
                "snapshot_restore": {
                    "snapshot_id": snapshot.id,
                    "target_source_id": source.id,
                    "reset_vectors": bool(request.reset_vectors),
                    "expected_snapshot_revision": expected_revision,
                },
                "progress_detail": {"phase": "validating"},
            },
            expires_at=datetime.now(UTC) + timedelta(hours=settings.octx_transfer_ttl_hours),
        )
        session.add(transfer)
        await session.flush()

        job = Job(
            type=JobType.OCTX_PREFLIGHT,
            source_id=source.id,
            status=JobStatus.QUEUED,
            payload={"transfer_id": transfer.id},
        )
        session.add(job)
        await session.flush()
        job_id = job.id
        await session.commit()
        committed = True
    except BaseException:
        if not committed:
            await session.rollback()
            try:
                from sag_api.services.deletion_cleanup import remove_path_strict

                staging_dir = bundle_storage.staging_dir(transfer_id)
                if staging_dir.exists():
                    await asyncio.to_thread(remove_path_strict, staging_dir)
            except Exception:
                log.warning(
                    "failed to clean staged snapshot restore transfer=%s", transfer_id, exc_info=True
                )
        raise

    await job_queue.enqueue(job_id)
    return SourceSnapshotOperationOut(
        kind="restore",
        snapshot_id=snapshot_id,
        transfer_id=transfer_id,
        status=OctxTransferStatus.VALIDATING.value,
        progress=0.02,
        phase="validating",
        error=None,
    )


async def snapshot_storage_count(session: AsyncSession, source_id: str) -> int:
    return int(
        await session.scalar(
            select(func.count(SourceSnapshot.id)).where(SourceSnapshot.source_id == source_id)
        )
        or 0
    )
