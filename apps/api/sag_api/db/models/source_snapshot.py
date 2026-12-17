from __future__ import annotations

from sqlalchemy import JSON, BigInteger, Boolean, ForeignKey, Index, String, Text
from sqlalchemy import Enum as SAEnum
from sqlalchemy.orm import Mapped, mapped_column

from sag_api.db.base import Base, IDMixin, TimestampMixin
from sag_api.enums import SourceSnapshotStatus


class SourceSnapshot(IDMixin, TimestampMixin, Base):
    """后端托管的信源快照（基于知识包 ZIP 持久化与切换）。"""

    __tablename__ = "source_snapshots"
    __table_args__ = (
        Index("ix_source_snapshots_source_created", "source_id", "created_at"),
    )

    source_id: Mapped[str] = mapped_column(
        String(32), ForeignKey("sources.id", ondelete="CASCADE"), index=True
    )
    status: Mapped[SourceSnapshotStatus] = mapped_column(
        SAEnum(SourceSnapshotStatus, native_enum=False, length=16),
        default=SourceSnapshotStatus.CREATING,
    )
    note: Mapped[str] = mapped_column(Text, default="")
    include_originals: Mapped[bool] = mapped_column(Boolean, default=True)
    include_vectors: Mapped[bool] = mapped_column(Boolean, default=True)
    vectors_included: Mapped[bool] = mapped_column(Boolean, default=False)
    archive_key: Mapped[str | None] = mapped_column(String(255), nullable=True, default=None)
    size_bytes: Mapped[int] = mapped_column(BigInteger, default=0)
    package_digest: Mapped[str | None] = mapped_column(String(128), nullable=True, default=None)
    summary: Mapped[dict] = mapped_column("summary_json", JSON, default=dict)
    export_transfer_id: Mapped[str | None] = mapped_column(String(32), nullable=True, default=None)
    error: Mapped[dict | None] = mapped_column("error_json", JSON, nullable=True, default=None)
