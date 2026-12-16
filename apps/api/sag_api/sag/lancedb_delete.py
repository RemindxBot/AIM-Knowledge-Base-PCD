"""Remove a whole LanceDB source partition inside SAG's guarded vector write."""

from collections.abc import Awaitable, Callable, Iterator, Sequence
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from time import perf_counter

from zleap.sag.core.adapters import defaults, registry
from zleap.sag.core.adapters.models import BulkResult, FailedItem
from zleap.sag.core.storage.index_schemas import MODE_INDEX_NAMES

_TABLE_KINDS = {
    "entity_vectors": "entities",
    "event_vectors_wide": "events",
    "event_entity_vectors": "associations",
    "source_chunks": "chunks",
}


@dataclass(frozen=True)
class VectorTableResult:
    position: int
    deleted_rows: int | None
    elapsed_ms: int | None  # None when the table was absent.


# Publish the actual plan before the first write, then each confirmed receipt.
VectorDeleteCallback = Callable[[tuple[str, ...], VectorTableResult | None], Awaitable[None]]


@dataclass
class _SourceDeletion:
    data_source_id: str
    on_progress: VectorDeleteCallback | None
    cleared: bool = False


_deletion: ContextVar[_SourceDeletion | None] = ContextVar("source_vector_deletion", default=None)


@contextmanager
def deleting_source_vectors(
    data_source_id: str, on_progress: VectorDeleteCallback | None = None,
) -> Iterator[None]:
    """Keep the range local to this task, even when other engines share the store."""
    token = _deletion.set(_SourceDeletion(data_source_id, on_progress))
    try:
        yield
    finally:
        _deletion.reset(token)


class _BatchLanceDBVectorStore(defaults.LanceDBVectorStore):
    async def delete(self, collection: str, ids: Sequence[str]) -> BulkResult:
        deletion = _deletion.get()
        if deletion is None:
            return await super().delete(collection, ids)
        if not ids or deletion.cleared:
            return BulkResult(succeeded_ids=tuple(ids))

        from lancedb.expr import col

        # SAG has hidden the source and holds its write lock at the first vector
        # call. SQL cascades can remove children before a later batch sees their IDs.
        indexes = MODE_INDEX_NAMES[self._storage_mode]
        kinds = tuple(_TABLE_KINDS.get(index, "other") for index in indexes)
        if deletion.on_progress is not None:
            await deletion.on_progress(kinds, None)
        for position, index in enumerate(indexes):
            try:
                table = await self._raw()._open_table(index)
                if table is None:
                    result = VectorTableResult(position, None, None)
                else:
                    started = perf_counter()
                    receipt = await table.delete(col("data_source_id") == deletion.data_source_id)
                    elapsed_ms = round((perf_counter() - started) * 1000)
                    result = VectorTableResult(position, getattr(receipt, "num_deleted_rows", None), elapsed_ms)
            except Exception as exc:
                # Leave the batch unacknowledged so SAG can replay it after a failure.
                reason = f"LanceDB batch delete failed ({type(exc).__name__})"
                return BulkResult(failed_items=tuple(FailedItem(record_id, reason) for record_id in ids))
            if deletion.on_progress is not None:
                await deletion.on_progress(kinds, result)
        deletion.cleared = True
        return BulkResult(succeeded_ids=tuple(ids))


def install_lancedb_batch_delete() -> None:
    registry.register("vector", "lancedb", _BatchLanceDBVectorStore)
