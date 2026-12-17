from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from sag_api.enums import SourceSnapshotStatus


class SourceSnapshotCreateRequest(BaseModel):
    note: str = Field(default="", max_length=2000)
    include_vectors: bool = True
    include_originals: bool = True


class SourceSnapshotUpdateRequest(BaseModel):
    note: str = Field(default="", max_length=2000)


class SourceSnapshotRestoreRequest(BaseModel):
    reset_vectors: bool = False
    expected_snapshot_revision: int | None = None


class SourceSnapshotDocumentSummary(BaseModel):
    id: str
    filename: str
    size_bytes: int = 0
    chunk_count: int = 0
    event_count: int = 0


class SourceSnapshotEmbeddingSummary(BaseModel):
    model: str | None = None
    dimensions: int | None = None
    provider: str | None = None


class SourceSnapshotSummaryOut(BaseModel):
    source_name: str = ""
    document_count: int = 0
    chunk_count: int = 0
    event_count: int = 0
    excluded_document_count: int = 0
    documents: list[SourceSnapshotDocumentSummary] = Field(default_factory=list)
    extraction_models: list[str] = Field(default_factory=list)
    embedding_model: SourceSnapshotEmbeddingSummary | None = None
    vectors_included: bool = False
    originals_included: bool = True


class SourceSnapshotOperationOut(BaseModel):
    kind: Literal["create", "restore"]
    snapshot_id: str
    transfer_id: str
    status: str
    progress: float = 0.0
    phase: str | None = None
    error: dict[str, Any] | None = None


class SourceSnapshotOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    source_id: str
    status: SourceSnapshotStatus
    is_active: bool = False
    note: str = ""
    include_originals: bool = True
    include_vectors: bool = True
    vectors_included: bool = False
    size_bytes: int = 0
    package_digest: str | None = None
    summary: SourceSnapshotSummaryOut = Field(default_factory=SourceSnapshotSummaryOut)
    export_transfer_id: str | None = None
    error: dict[str, Any] | None = None
    created_at: datetime
    updated_at: datetime


class SourceSnapshotListOut(BaseModel):
    source_id: str
    snapshot_revision: int = 0
    active_snapshot_id: str | None = None
    active_operation: SourceSnapshotOperationOut | None = None
    last_operation: SourceSnapshotOperationOut | None = None
    ready_document_count: int = 0
    excluded_document_count: int = 0
    processing_document_count: int = 0
    total_size_bytes: int = 0
    snapshots: list[SourceSnapshotOut] = Field(default_factory=list)
