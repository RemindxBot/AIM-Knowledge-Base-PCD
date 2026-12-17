from __future__ import annotations

import hashlib
import os
import re
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

from sag_api.core.config import settings
from sag_api.core.errors import NotFoundError, ValidationError
from sag_api.db.base import new_id
from sag_api.octx.storage import FileSignature, StoredUpload
from sag_api.services.deletion_cleanup import remove_path_strict
from sag_api.services.knowledge_bundle_export import KnowledgeBundleStorage, long_path

_SAFE_COMPONENT = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_COPY_CHUNK_BYTES = 1024 * 1024


@dataclass(frozen=True)
class PublishedSnapshotArchive:
    archive_key: str
    path: Path
    size_bytes: int
    package_digest: str


def _normalize_digest(value: str | None) -> str | None:
    if not value:
        return None
    raw = str(value).strip()
    if raw.startswith("sha256:"):
        return raw
    return f"sha256:{raw}"


def _file_sha256(path: Path) -> tuple[str, int]:
    digest = hashlib.sha256()
    size = 0
    with long_path(path).open("rb") as handle:
        while chunk := handle.read(_COPY_CHUNK_BYTES):
            digest.update(chunk)
            size += len(chunk)
    return f"sha256:{digest.hexdigest()}", size


class SourceSnapshotStorage:
    """Dedicated non-expiring storage for backend-managed source snapshots."""

    def __init__(self, root: Path) -> None:
        self.root = root.expanduser().resolve()

    @staticmethod
    def _component(value: str) -> str:
        if value in {"", ".", ".."} or not _SAFE_COMPONENT.fullmatch(value):
            raise ValueError("invalid source snapshot path component")
        return value

    def source_dir(self, source_id: str) -> Path:
        return self.root / self._component(source_id)

    def archive_key(self, source_id: str, snapshot_id: str) -> str:
        return f"{self._component(source_id)}/{self._component(snapshot_id)}.zip"

    def resolve_key(self, key: str) -> Path:
        logical = PurePosixPath(key)
        if (
            logical.is_absolute()
            or len(logical.parts) != 2
            or any(part in {"", ".", ".."} for part in logical.parts)
        ):
            raise ValueError("invalid source snapshot archive key")
        source_part, filename = logical.parts
        if not filename.endswith(".zip"):
            raise ValueError("invalid source snapshot archive key")
        stem = filename[:-4]
        if key != self.archive_key(source_part, stem):
            raise ValueError("invalid source snapshot archive key")
        target = (self.root / Path(*logical.parts)).resolve()
        if target == self.root or self.root not in target.parents:
            raise ValueError("invalid source snapshot archive key")
        return target

    def exists(self, archive_key: str | None) -> bool:
        if not archive_key:
            return False
        try:
            target = self.resolve_key(archive_key)
        except ValueError:
            return False
        return long_path(target).is_file()

    def publish_archive(
        self,
        source_zip: Path,
        *,
        source_id: str,
        snapshot_id: str,
        expected_digest: str | None = None,
    ) -> PublishedSnapshotArchive:
        """Copy an exported bundle ZIP into managed snapshot storage atomically.

        Safe to retry idempotently after a crash between filesystem publication
        and database commit.
        """
        key = self.archive_key(source_id, snapshot_id)
        target = self.resolve_key(key)
        expected = _normalize_digest(expected_digest)

        if long_path(target).is_file():
            existing_digest, existing_size = _file_sha256(target)
            if expected is None or existing_digest == expected:
                return PublishedSnapshotArchive(
                    archive_key=key,
                    path=target,
                    size_bytes=existing_size,
                    package_digest=existing_digest,
                )

        if not long_path(source_zip).is_file():
            raise NotFoundError("exported snapshot archive not found on disk")

        target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        temp = target.parent / f"{self._component(snapshot_id)}.zip.tmp.{new_id()[:8]}"
        digest = hashlib.sha256()
        size = 0
        try:
            with long_path(source_zip).open("rb") as reader, long_path(temp).open("wb") as writer:
                while chunk := reader.read(_COPY_CHUNK_BYTES):
                    digest.update(chunk)
                    size += len(chunk)
                    writer.write(chunk)
                writer.flush()
                os.fsync(writer.fileno())
            if size == 0:
                raise ValidationError("snapshot archive is empty")
            actual_digest = f"sha256:{digest.hexdigest()}"
            if expected is not None and actual_digest != expected:
                raise ValidationError("snapshot archive digest verification failed")
            temp.chmod(0o400)
            if os.name == "nt" and long_path(target).is_file():
                remove_path_strict(long_path(target))
            os.replace(long_path(temp), long_path(target))
            return PublishedSnapshotArchive(
                archive_key=key,
                path=target,
                size_bytes=size,
                package_digest=actual_digest,
            )
        except BaseException:
            if long_path(temp).exists():
                try:
                    remove_path_strict(long_path(temp))
                except OSError:
                    pass
            raise

    def stage_for_import(
        self,
        archive_key: str,
        *,
        bundle_storage: KnowledgeBundleStorage,
        transfer_id: str,
        expected_digest: str | None = None,
    ) -> StoredUpload:
        """Copy a managed snapshot ZIP into a knowledge bundle import staging dir."""
        source_path = self.resolve_key(archive_key)
        if not long_path(source_path).is_file():
            raise NotFoundError("快照归档文件不存在或已被清理")
        expected = _normalize_digest(expected_digest)

        directory = bundle_storage.staging_dir(transfer_id)
        directory.mkdir(parents=True, exist_ok=False, mode=0o700)
        partial = directory / "input.partial"
        final = directory / "input.zip"
        digest = hashlib.sha256()
        size = 0
        try:
            descriptor = os.open(partial, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            with os.fdopen(descriptor, "wb") as writer, long_path(source_path).open("rb") as reader:
                while chunk := reader.read(_COPY_CHUNK_BYTES):
                    size += len(chunk)
                    digest.update(chunk)
                    writer.write(chunk)
                writer.flush()
                os.fsync(writer.fileno())
            if size == 0:
                raise ValidationError("快照归档文件为空")
            actual_hex = digest.hexdigest()
            if expected is not None and f"sha256:{actual_hex}" != expected:
                raise ValidationError("快照归档校验失败，文件可能已损坏")
            os.replace(partial, final)
            final.chmod(0o400)
            signature = FileSignature.from_path(final)
            return StoredUpload(
                path=final,
                key=f"staging/{bundle_storage._component(transfer_id)}/input.zip",
                sha256=actual_hex,
                size_bytes=size,
                signature=signature,
            )
        except BaseException:
            partial.unlink(missing_ok=True)
            final.unlink(missing_ok=True)
            try:
                directory.rmdir()
            except OSError:
                pass
            raise

    def delete_archive(self, archive_key: str | None) -> None:
        if not archive_key:
            return
        try:
            target = self.resolve_key(archive_key)
        except ValueError:
            return
        if long_path(target).exists():
            remove_path_strict(long_path(target))

    def delete_source_dir(self, source_id: str) -> None:
        directory = self.source_dir(source_id)
        if long_path(directory).exists():
            remove_path_strict(long_path(directory))

    def cleanup_orphan_temps(self, source_id: str) -> None:
        directory = self.source_dir(source_id)
        if not long_path(directory).is_dir():
            return
        for entry in directory.glob("*.zip.tmp.*"):
            try:
                remove_path_strict(long_path(entry))
            except OSError:
                pass


def default_source_snapshot_storage() -> SourceSnapshotStorage:
    return SourceSnapshotStorage(
        Path(settings.effective_data_dir).expanduser().resolve() / "source-snapshots"
    )
