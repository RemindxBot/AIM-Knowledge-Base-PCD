from __future__ import annotations

import hashlib
import zipfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from sag_api.core.db import SessionLocal, init_db
from sag_api.core.errors import ConflictError, ValidationError
from sag_api.db.base import new_id
from sag_api.db.models import Document, OctxTransfer, Source, SourceSnapshot
from sag_api.enums import (
    ConnectorKind,
    DocumentStatus,
    OctxTransferStatus,
    SourceSnapshotStatus,
    SourceStatus,
    SourceType,
)
from sag_api.jobs.octx_tasks import _record_transfer_error
from sag_api.main import app
from sag_api.schemas.source_snapshot import (
    SourceSnapshotCreateRequest,
    SourceSnapshotRestoreRequest,
    SourceSnapshotUpdateRequest,
)
from sag_api.services.knowledge_bundle_export import (
    KnowledgeBundleStorage,
    _complete_export,
)
from sag_api.services.knowledge_bundle_import import (
    _analyze_conflicts,
    auto_submit_snapshot_restore_decision,
)
from sag_api.services.octx_gc_service import gc_expired_transfers
from sag_api.services.source_operation_service import touch_source_revision
from sag_api.services.source_snapshot_service import (
    build_snapshot_summary,
    create_source_snapshot,
    delete_source_snapshot,
    list_source_snapshots,
    reconcile_source_snapshot_state,
    restore_source_snapshot,
    update_source_snapshot,
)
from sag_api.services.source_snapshot_storage import (
    SourceSnapshotStorage,
    default_source_snapshot_storage,
)


def _make_zip(path: Path, content: bytes = b"hello snapshot") -> tuple[Path, str]:
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("bundle-manifest.json", content)
    digest = "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()
    return path, digest


async def _seed_source(
    session,
    *,
    name: str = "Snapshot Test Source",
    ready_docs: int = 1,
    failed_docs: int = 0,
    processing_docs: int = 0,
) -> Source:
    source = Source(
        id=new_id(),
        name=name,
        description="desc",
        source_type=SourceType.DOCUMENT,
        connector_kind=ConnectorKind.FILE_UPLOAD,
        sag_source_config_id=f"src_{new_id()[:16]}",
        status=SourceStatus.ACTIVE,
        document_count=ready_docs,
        chunk_count=ready_docs * 10,
        event_count=ready_docs * 20,
    )
    session.add(source)
    await session.flush()
    for idx in range(ready_docs):
        session.add(
            Document(
                id=new_id(),
                source_id=source.id,
                filename=f"ready_{idx}.pdf",
                content_type="application/pdf",
                size_bytes=1024,
                storage_path=f"/tmp/ready_{idx}.pdf",
                status=DocumentStatus.READY,
                sag_source_id=f"art_{new_id()[:12]}",
                chunk_count=10,
                event_count=20,
                is_active=True,
            )
        )
    for idx in range(failed_docs):
        session.add(
            Document(
                id=new_id(),
                source_id=source.id,
                filename=f"failed_{idx}.pdf",
                content_type="application/pdf",
                size_bytes=512,
                storage_path=f"/tmp/failed_{idx}.pdf",
                status=DocumentStatus.FAILED,
                is_active=True,
            )
        )
    for idx in range(processing_docs):
        session.add(
            Document(
                id=new_id(),
                source_id=source.id,
                filename=f"proc_{idx}.pdf",
                content_type="application/pdf",
                size_bytes=512,
                storage_path=f"/tmp/proc_{idx}.pdf",
                status=DocumentStatus.EXTRACTING,
                is_active=True,
            )
        )
    await session.commit()
    await session.refresh(source)
    return source


def test_snapshot_storage_publish_verify_stage_and_traversal(tmp_path: Path):
    storage = SourceSnapshotStorage(tmp_path / "source-snapshots")
    bundle_storage = KnowledgeBundleStorage(tmp_path / "octx", max_upload_bytes=10 * 1024 * 1024)
    src_zip, digest = _make_zip(tmp_path / "export.zip")

    with pytest.raises(ValueError):
        storage.resolve_key("../escape/foo.zip")
    with pytest.raises(ValueError):
        storage.resolve_key("a/b/c.zip")

    # Digest mismatch rejected
    with pytest.raises(ValidationError):
        storage.publish_archive(
            src_zip,
            source_id="src1",
            snapshot_id="snap1",
            expected_digest="sha256:" + "0" * 64,
        )

    published = storage.publish_archive(
        src_zip, source_id="src1", snapshot_id="snap1", expected_digest=digest
    )
    assert published.archive_key == "src1/snap1.zip"
    assert published.package_digest == digest
    assert storage.exists(published.archive_key)

    # Idempotent retry succeeds even if original temporary ZIP is gone
    src_zip.unlink()
    published_again = storage.publish_archive(
        src_zip, source_id="src1", snapshot_id="snap1", expected_digest=digest
    )
    assert published_again.package_digest == digest

    # Stage for import verifies digest
    staged = storage.stage_for_import(
        published.archive_key,
        bundle_storage=bundle_storage,
        transfer_id="tr1",
        expected_digest=digest,
    )
    assert staged.path.is_file()
    assert f"sha256:{staged.sha256}" == digest

    storage.delete_archive(published.archive_key)
    assert not storage.exists(published.archive_key)


@pytest.mark.asyncio
async def test_create_validation_and_concurrent_reservation():
    await init_db()
    queue = AsyncMock()
    async with SessionLocal() as session:
        empty_source = await _seed_source(session, ready_docs=0)
        with pytest.raises(ConflictError):
            await create_source_snapshot(
                session,
                empty_source.id,
                SourceSnapshotCreateRequest(note="empty"),
                job_queue=queue,
                requested_by_user_id="u1",
            )

        busy_source = await _seed_source(session, ready_docs=1, processing_docs=1)
        with pytest.raises(ConflictError):
            await create_source_snapshot(
                session,
                busy_source.id,
                SourceSnapshotCreateRequest(note="busy"),
                job_queue=queue,
                requested_by_user_id="u1",
            )

        mixed_source = await _seed_source(session, ready_docs=2, failed_docs=1)
        mixed_id = mixed_source.id
        created = await create_source_snapshot(
            session,
            mixed_id,
            SourceSnapshotCreateRequest(note="  first snapshot  ", include_vectors=False),
            job_queue=queue,
            requested_by_user_id="u1",
        )
        assert created.status is SourceSnapshotStatus.CREATING
        assert created.note == "first snapshot"
        assert created.include_vectors is False
        assert created.summary.excluded_document_count == 1
        assert queue.enqueue.await_count == 1

        # Second concurrent create must be rejected with ConflictError
        with pytest.raises(ConflictError):
            await create_source_snapshot(
                session,
                mixed_id,
                SourceSnapshotCreateRequest(note="second"),
                job_queue=queue,
                requested_by_user_id="u1",
            )

        # Deleting a CREATING snapshot must be rejected
        with pytest.raises(ConflictError):
            await delete_source_snapshot(session, mixed_id, created.id)


@pytest.mark.asyncio
async def test_export_completion_conditional_activation_gc_and_invalidation(tmp_path: Path):
    await init_db()
    queue = AsyncMock()
    bundle_storage = KnowledgeBundleStorage(tmp_path / "octx", max_upload_bytes=10 * 1024 * 1024)

    async with SessionLocal() as session:
        source = await _seed_source(session, name="Rocket Docs", ready_docs=2)
        created = await create_source_snapshot(
            session,
            source.id,
            SourceSnapshotCreateRequest(note="v1", include_vectors=True),
            job_queue=queue,
            requested_by_user_id="u1",
        )
        transfer = await session.get(OctxTransfer, created.export_transfer_id)
        assert transfer is not None
        transfer.status = OctxTransferStatus.PACKAGING

        temp_zip, digest = _make_zip(tmp_path / "temp_bundle.zip", b'{"ok":true}')
        transfer.checkpoint = {
            **dict(transfer.checkpoint or {}),
            "pending_publication": {
                "digest": digest,
                "version": "1.0",
                "sources": [
                    {
                        "id": source.id,
                        "name": source.name,
                        "documents": [
                            {
                                "id": "d1",
                                "filename": "a.pdf",
                                "size_bytes": 100,
                                "chunk_count": 5,
                                "event_count": 10,
                                "extraction_model": {"model": "deepseek-v4.1"},
                            },
                            {
                                "id": "d2",
                                "filename": "b.pdf",
                                "size_bytes": 200,
                                "chunk_count": 7,
                                "event_count": 14,
                                "extraction_model": {"model": "gpt-4o"},
                            },
                        ],
                    }
                ],
                "profiles": [
                    {
                        "source_id": source.id,
                        "extraction_models": [
                            {"model": "deepseek-v4.1"},
                            {"model": "gpt-4o"},
                        ],
                        "embedding_model": {
                            "model": "qwen3-vl-embedding",
                            "dimensions": 1024,
                            "provider": "openai",
                        },
                        "vectors_included": True,
                    }
                ],
                "counts": {"documents": 2, "chunks": 12, "events": 24},
                "file_count": 3,
                "warnings": [],
                "captured_snapshot_revision": int(source.snapshot_revision or 0),
            },
        }
        await session.commit()

        await _complete_export(session, transfer, storage=bundle_storage, temporary=temp_zip)
        await session.refresh(source)
        snap = await session.get(SourceSnapshot, created.id)
        assert snap is not None
        assert snap.status is SourceSnapshotStatus.READY
        assert snap.vectors_included is True
        assert snap.package_digest == digest
        assert snap.summary["extraction_models"] == ["deepseek-v4.1", "gpt-4o"]
        assert snap.summary["embedding_model"]["dimensions"] == 1024
        assert source.active_snapshot_id == snap.id
        assert source.active_snapshot_op_transfer_id is None

        # Expiring and GC'ing the OCTX transfer must NOT remove the managed snapshot ZIP
        transfer.expires_at = datetime.now(UTC) - timedelta(hours=1)
        await session.commit()
        await gc_expired_transfers(session, storage=bundle_storage)
        snap_storage = default_source_snapshot_storage()
        assert snap_storage.exists(snap.archive_key)

        # Updating note works
        updated = await update_source_snapshot(
            session, source.id, snap.id, SourceSnapshotUpdateRequest(note="updated note")
        )
        assert updated.note == "updated note"

        # Mutation via touch_source_revision invalidates active_snapshot_id even without OctxSourceBinding
        await touch_source_revision(session, source.id)
        await session.commit()
        await session.refresh(source)
        assert source.active_snapshot_id is None
        assert source.snapshot_revision >= 1

        # Clean up created snapshot archive
        await delete_source_snapshot(session, source.id, snap.id)
        assert not snap_storage.exists(snap.archive_key)


@pytest.mark.asyncio
async def test_mutation_during_export_leaves_snapshot_ready_but_inactive(tmp_path: Path):
    await init_db()
    queue = AsyncMock()
    bundle_storage = KnowledgeBundleStorage(tmp_path / "octx2", max_upload_bytes=10 * 1024 * 1024)

    async with SessionLocal() as session:
        source = await _seed_source(session, name="Race Source", ready_docs=1)
        created = await create_source_snapshot(
            session,
            source.id,
            SourceSnapshotCreateRequest(note="race"),
            job_queue=queue,
            requested_by_user_id="u1",
        )
        captured_rev = int(source.snapshot_revision or 0)
        # Simulate concurrent source mutation before publication commits
        await touch_source_revision(session, source.id)
        await session.commit()

        transfer = await session.get(OctxTransfer, created.export_transfer_id)
        assert transfer is not None
        transfer.status = OctxTransferStatus.PACKAGING
        temp_zip, digest = _make_zip(tmp_path / "race.zip", b'{"race":true}')
        transfer.checkpoint = {
            **dict(transfer.checkpoint or {}),
            "pending_publication": {
                "digest": digest,
                "version": "1.0",
                "sources": [{"id": source.id, "name": source.name, "documents": []}],
                "profiles": [{"source_id": source.id, "vectors_included": False}],
                "counts": {"documents": 1, "chunks": 10, "events": 20},
                "file_count": 1,
                "warnings": [],
                "captured_snapshot_revision": captured_rev,
            },
        }
        await session.commit()

        await _complete_export(session, transfer, storage=bundle_storage, temporary=temp_zip)
        await session.refresh(source)
        snap = await session.get(SourceSnapshot, created.id)
        assert snap is not None
        assert snap.status is SourceSnapshotStatus.READY
        assert source.active_snapshot_id is None  # revision mismatch => NOT activated!
        await delete_source_snapshot(session, source.id, snap.id)


@pytest.mark.asyncio
async def test_restore_conflict_resolution_after_rename_and_failure_reconciliation(tmp_path: Path):
    await init_db()
    queue = AsyncMock()
    snap_storage = default_source_snapshot_storage()

    async with SessionLocal() as session:
        source = await _seed_source(session, name="Original Name", ready_docs=1)
        source_id = source.id
        zip_path, digest = _make_zip(tmp_path / "snap_restore.zip")
        snap_id = new_id()
        published = snap_storage.publish_archive(
            zip_path, source_id=source_id, snapshot_id=snap_id, expected_digest=digest
        )
        snap = SourceSnapshot(
            id=snap_id,
            source_id=source_id,
            status=SourceSnapshotStatus.READY,
            note="ready snap",
            include_originals=True,
            include_vectors=True,
            vectors_included=True,
            archive_key=published.archive_key,
            size_bytes=published.size_bytes,
            package_digest=published.package_digest,
            summary=build_snapshot_summary(
                source_metadata={"name": source.name, "documents": []},
                profile={"vectors_included": True},
                counts={"documents": 1, "chunks": 10, "events": 20},
            ),
        )
        session.add(snap)
        source.active_snapshot_id = snap_id
        await session.commit()

        # Rename source; forced_target_source_id must bind when archive origin matches source_id
        source.name = "Renamed Source"
        await session.commit()
        conflicts, targets, revisions = await _analyze_conflicts(
            session,
            {"sources": [{"id": source_id, "name": "Original Name", "documents": []}]},
            forced_target_source_id=source_id,
        )
        assert len(conflicts) == 1
        assert targets == {source_id: source_id}
        assert source_id in revisions

        # Mismatched origin source id must be rejected
        with pytest.raises(ValidationError):
            await _analyze_conflicts(
                session,
                {"sources": [{"id": "different-source-id", "name": "Original Name", "documents": []}]},
                forced_target_source_id=source_id,
            )

        # Stale expected_snapshot_revision rejected with ConflictError
        with pytest.raises(ConflictError):
            await restore_source_snapshot(
                session,
                source_id,
                snap_id,
                SourceSnapshotRestoreRequest(expected_snapshot_revision=999),
                job_queue=queue,
                requested_by_user_id="u1",
            )

        # Multi-source archive must be rejected for snapshot restore
        with pytest.raises(ValidationError):
            await _analyze_conflicts(
                session,
                {"sources": [{"id": "s1"}, {"id": "s2"}]},
                forced_target_source_id=source_id,
            )

        # Start restore -> blocks delete & concurrent restore
        op = await restore_source_snapshot(
            session,
            source_id,
            snap_id,
            SourceSnapshotRestoreRequest(reset_vectors=False),
            job_queue=queue,
            requested_by_user_id="u1",
        )
        assert op.kind == "restore"
        with pytest.raises(ConflictError):
            await delete_source_snapshot(session, source_id, snap_id)
        with pytest.raises(ConflictError):
            await restore_source_snapshot(
                session,
                source_id,
                snap_id,
                SourceSnapshotRestoreRequest(),
                job_queue=queue,
                requested_by_user_id="u1",
            )

        # Auto-decision from DECISION_REQUIRED is idempotent
        transfer = await session.get(OctxTransfer, op.transfer_id)
        assert transfer is not None
        transfer.status = OctxTransferStatus.DECISION_REQUIRED
        transfer.checkpoint = {
            **dict(transfer.checkpoint or {}),
            "bundle_metadata": {
                "sources": [{"id": source_id, "name": "Original Name", "documents": []}]
            },
            "conflict_targets": {source_id: source_id},
        }
        await session.commit()
        planned = await auto_submit_snapshot_restore_decision(session, transfer, job_queue=queue)
        assert planned.status is OctxTransferStatus.QUEUED
        planned_again = await auto_submit_snapshot_restore_decision(session, planned, job_queue=queue)
        assert planned_again.status is OctxTransferStatus.QUEUED

        # Terminal restore failure keeps snapshot READY, preserves previous active_snapshot_id, releases op
        await _record_transfer_error(
            session,
            transfer.id,
            RuntimeError("boom"),
            retry_status=OctxTransferStatus.QUEUED,
            exhausted=True,
        )
        source = await session.get(Source, source_id, populate_existing=True)
        snap = await session.get(SourceSnapshot, snap_id, populate_existing=True)
        assert source is not None and snap is not None
        assert snap.status is SourceSnapshotStatus.READY
        assert source.active_snapshot_id == snap_id
        assert source.active_snapshot_op_transfer_id is None

        # list_source_snapshots exposes terminal failed restore via last_operation
        listed_after_fail = await list_source_snapshots(session, source_id)
        assert listed_after_fail.active_operation is None
        assert listed_after_fail.last_operation is not None
        assert listed_after_fail.last_operation.transfer_id == transfer.id
        assert listed_after_fail.last_operation.status == "failed"

        # Deleting active snapshot clears active_snapshot_id
        await delete_source_snapshot(session, source_id, snap_id)
        source = await session.get(Source, source_id, populate_existing=True)
        assert source is not None
        assert source.active_snapshot_id is None

        # In-session invalidation must not leave expired attributes that break SourceOut serialization
        from sag_api.schemas.source import SourceOut

        await touch_source_revision(session, source_id)
        serialized = SourceOut.model_validate(source)
        assert serialized.active_snapshot_id is None


@pytest.mark.asyncio
async def test_reconcile_abandoned_creating_snapshot():
    await init_db()
    async with SessionLocal() as session:
        source = await _seed_source(session, name="Reconcile Source", ready_docs=1)
        snap = SourceSnapshot(
            id=new_id(),
            source_id=source.id,
            status=SourceSnapshotStatus.CREATING,
            note="abandoned",
            export_transfer_id="missing_transfer_id",
        )
        source.active_snapshot_op_kind = "create"
        source.active_snapshot_op_transfer_id = "missing_transfer_id"
        source.active_snapshot_op_snapshot_id = snap.id
        session.add(snap)
        await session.commit()

        changed = await reconcile_source_snapshot_state(session, source)
        assert changed is True
        await session.refresh(snap)
        await session.refresh(source)
        assert snap.status is SourceSnapshotStatus.FAILED
        assert source.active_snapshot_op_transfer_id is None


@pytest.mark.asyncio
async def test_source_snapshots_http_endpoints():
    await init_db()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # Register or login a user
        email = f"snap_{new_id()[:8]}@example.com"
        reg = await client.post(
            "/api/v1/auth/register",
            json={"email": email, "password": "Password123!", "name": "Snap User"},
        )
        if reg.status_code == 201:
            token = reg.json()["access_token"]
        else:
            login = await client.post(
                "/api/v1/auth/login",
                json={"email": email, "password": "Password123!"},
            )
            assert login.status_code == 200
            token = login.json()["access_token"]
        headers = {"Authorization": f"Bearer {token}"}

        async with SessionLocal() as session:
            source = await _seed_source(session, name="HTTP Snap Source", ready_docs=1)
            source_id = source.id

        listed = await client.get(f"/api/v1/sources/{source_id}/snapshots", headers=headers)
        assert listed.status_code == 200
        body = listed.json()
        assert body["source_id"] == source_id
        assert body["ready_document_count"] == 1
        assert body["snapshots"] == []

        source_resp = await client.get(f"/api/v1/sources/{source_id}", headers=headers)
        assert source_resp.status_code == 200
        assert "active_snapshot_id" in source_resp.json()
        assert source_resp.json()["active_snapshot_id"] is None

        # Verify list_source_snapshots helper agrees
        async with SessionLocal() as session:
            out = await list_source_snapshots(session, source_id)
            assert out.ready_document_count == 1
            rows = list(
                await session.scalars(select(SourceSnapshot).where(SourceSnapshot.source_id == source_id))
            )
            assert len(rows) == 0
