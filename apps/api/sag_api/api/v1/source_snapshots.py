from __future__ import annotations

from fastapi import APIRouter, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession

from sag_api.core.db import get_session
from sag_api.core.deps import get_current_user, get_job_queue
from sag_api.db.models import User
from sag_api.jobs import JobQueue
from sag_api.schemas.source_snapshot import (
    SourceSnapshotCreateRequest,
    SourceSnapshotListOut,
    SourceSnapshotOperationOut,
    SourceSnapshotOut,
    SourceSnapshotRestoreRequest,
    SourceSnapshotUpdateRequest,
)
from sag_api.services.source_snapshot_service import (
    create_source_snapshot,
    delete_source_snapshot,
    list_source_snapshots,
    restore_source_snapshot,
    update_source_snapshot,
)

router = APIRouter(prefix="/sources/{source_id}/snapshots", tags=["source-snapshots"])


@router.get("", response_model=SourceSnapshotListOut)
async def list_snapshots(
    source_id: str,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> SourceSnapshotListOut:
    return await list_source_snapshots(session, source_id)


@router.post("", response_model=SourceSnapshotOut, status_code=202)
async def create_snapshot(
    source_id: str,
    body: SourceSnapshotCreateRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
    job_queue: JobQueue = Depends(get_job_queue),
) -> SourceSnapshotOut:
    return await create_source_snapshot(
        session,
        source_id,
        body,
        job_queue=job_queue,
        requested_by_user_id=user.id,
    )


@router.patch("/{snapshot_id}", response_model=SourceSnapshotOut)
async def update_snapshot(
    source_id: str,
    snapshot_id: str,
    body: SourceSnapshotUpdateRequest,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> SourceSnapshotOut:
    return await update_source_snapshot(session, source_id, snapshot_id, body)


@router.delete("/{snapshot_id}", status_code=204)
async def delete_snapshot(
    source_id: str,
    snapshot_id: str,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> Response:
    await delete_source_snapshot(session, source_id, snapshot_id)
    return Response(status_code=204)


@router.post("/{snapshot_id}/restore", response_model=SourceSnapshotOperationOut, status_code=202)
async def restore_snapshot(
    source_id: str,
    snapshot_id: str,
    body: SourceSnapshotRestoreRequest | None = None,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
    job_queue: JobQueue = Depends(get_job_queue),
) -> SourceSnapshotOperationOut:
    return await restore_source_snapshot(
        session,
        source_id,
        snapshot_id,
        body or SourceSnapshotRestoreRequest(),
        job_queue=job_queue,
        requested_by_user_id=user.id,
    )
