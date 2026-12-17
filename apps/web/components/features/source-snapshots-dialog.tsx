"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import {
  Check,
  ChevronDown,
  ChevronUp,
  History,
  Loader2,
  Pencil,
  RotateCcw,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import type {
  SourceSnapshot,
  SourceSnapshotListResponse,
  SourceSnapshotOperation,
} from "@/lib/types";

interface SourceSnapshotsDialogProps {
  sourceId: string;
  sourceName: string;
  currentDocumentCount: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSourceUpdated: () => void;
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function SourceSnapshotsDialog({
  sourceId,
  sourceName,
  currentDocumentCount,
  open,
  onOpenChange,
  onSourceUpdated,
}: SourceSnapshotsDialogProps) {
  const t = useTranslations("SourceSnapshots");
  const [data, setData] = React.useState<SourceSnapshotListResponse | null>(
    null,
  );
  const [loading, setLoading] = React.useState(false);
  const [note, setNote] = React.useState("");
  const [includeVectors, setIncludeVectors] = React.useState(true);
  const [creating, setCreating] = React.useState(false);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editingNote, setEditingNote] = React.useState("");
  const [savingNote, setSavingNote] = React.useState(false);
  const [expandedDocs, setExpandedDocs] = React.useState<
    Record<string, boolean>
  >({});
  const [restoreTarget, setRestoreTarget] =
    React.useState<SourceSnapshot | null>(null);
  const [deleteTarget, setDeleteTarget] =
    React.useState<SourceSnapshot | null>(null);
  const [restoring, setRestoring] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);

  const prevOpRef = React.useRef<SourceSnapshotOperation | null>(null);
  const requestSeqRef = React.useRef(0);

  const loadSnapshots = React.useCallback(
    async (silent = false) => {
      const seq = ++requestSeqRef.current;
      if (!silent) setLoading(true);
      try {
        const result = await api.listSourceSnapshots(sourceId);
        if (seq !== requestSeqRef.current) return;
        const prevOp = prevOpRef.current;
        const nextOp = result.active_operation ?? null;
        if (prevOp && !nextOp) {
          const terminal =
            result.last_operation?.transfer_id === prevOp.transfer_id
              ? result.last_operation
              : null;
          if (prevOp.kind === "restore") {
            if (terminal?.status === "ready") {
              toast.success(t("restoreSuccess"));
              onSourceUpdated();
            } else if (terminal && terminal.status !== "ready") {
              toast.error(terminal.error?.message || t("restoreFailed"));
            }
          } else if (prevOp.kind === "create") {
            const finished = result.snapshots.find(
              (item) => item.id === prevOp.snapshot_id,
            );
            if (terminal?.status === "ready" || finished?.status === "ready") {
              toast.success(t("createSuccess"));
              onSourceUpdated();
            } else if (
              (terminal && terminal.status !== "ready") ||
              finished?.status === "failed"
            ) {
              toast.error(
                terminal?.error?.message ||
                  finished?.error?.message ||
                  t("actionFailed"),
              );
            }
          }
        }
        prevOpRef.current = nextOp;
        setData(result);
      } catch (error) {
        if (seq === requestSeqRef.current && !silent) {
          toast.error(
            error instanceof Error ? error.message : t("loadFailed"),
          );
        }
      } finally {
        if (seq === requestSeqRef.current && !silent) setLoading(false);
      }
    },
    [onSourceUpdated, sourceId, t],
  );

  React.useEffect(() => {
    if (!open) {
      prevOpRef.current = null;
      setRestoreTarget(null);
      setDeleteTarget(null);
      setEditingId(null);
      return;
    }
    void loadSnapshots(false);
  }, [open, loadSnapshots]);

  const hasPendingWork = Boolean(
    data?.active_operation ||
      data?.snapshots.some((item) => item.status === "creating"),
  );

  React.useEffect(() => {
    if (!open || !hasPendingWork) return;
    let cancelled = false;
    let timerId: number | null = null;
    const tick = async () => {
      await loadSnapshots(true);
      if (!cancelled) {
        timerId = window.setTimeout(() => {
          void tick();
        }, 1500);
      }
    };
    timerId = window.setTimeout(() => {
      void tick();
    }, 1500);
    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [open, hasPendingWork, loadSnapshots]);

  const activeOp = data?.active_operation ?? null;
  const canCreate =
    !creating &&
    !hasPendingWork &&
    (data?.ready_document_count ?? 0) > 0 &&
    (data?.processing_document_count ?? 0) === 0;

  const handleCreate = async () => {
    if (!canCreate) return;
    setCreating(true);
    try {
      await api.createSourceSnapshot(sourceId, {
        note: note.trim(),
        include_vectors: includeVectors,
        include_originals: true,
      });
      setNote("");
      toast.success(t("createStarted"));
      await loadSnapshots(true);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("actionFailed"));
    } finally {
      setCreating(false);
    }
  };

  const handleSaveNote = async (snapshotId: string) => {
    setSavingNote(true);
    try {
      const updated = await api.updateSourceSnapshot(sourceId, snapshotId, {
        note: editingNote.trim(),
      });
      setData((prev) =>
        prev
          ? {
              ...prev,
              snapshots: prev.snapshots.map((item) =>
                item.id === snapshotId ? updated : item,
              ),
            }
          : prev,
      );
      setEditingId(null);
      toast.success(t("noteSaved"));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("actionFailed"));
    } finally {
      setSavingNote(false);
    }
  };

  const handleConfirmRestore = async () => {
    if (!restoreTarget) return;
    setRestoring(true);
    try {
      const op = await api.restoreSourceSnapshot(sourceId, restoreTarget.id, {
        expected_snapshot_revision: data?.snapshot_revision,
      });
      prevOpRef.current = op;
      setRestoreTarget(null);
      toast.success(t("restoreStarted"));
      await loadSnapshots(true);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("actionFailed"));
    } finally {
      setRestoring(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const wasActive = deleteTarget.is_active;
      await api.deleteSourceSnapshot(sourceId, deleteTarget.id);
      setDeleteTarget(null);
      toast.success(t("deleteSuccess"));
      await loadSnapshots(true);
      if (wasActive) onSourceUpdated();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("actionFailed"));
    } finally {
      setDeleting(false);
    }
  };

  const progressPct = activeOp
    ? Math.max(2, Math.min(100, Math.round(activeOp.progress * 100)))
    : 0;

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[calc(100dvh-2rem)] max-w-2xl flex-col overflow-hidden">
          <DialogHeader className="shrink-0">
            <DialogTitle className="flex items-center gap-2">
              <History className="size-4" />
              {t("title")} · {sourceName}
            </DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>

          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
            <div className="rounded-lg border bg-muted/20 p-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h3 className="text-sm font-medium">
                  {t("createSectionTitle")}
                </h3>
                {data && data.total_size_bytes > 0 && (
                  <span className="text-xs text-muted-foreground">
                    {t("totalStorage", {
                      size: formatBytes(data.total_size_bytes),
                    })}
                  </span>
                )}
              </div>

              {data && data.processing_document_count > 0 && (
                <Alert className="mb-3">
                  <TriangleAlert className="size-4" />
                  <AlertDescription>
                    {t("processingWarning", {
                      count: data.processing_document_count,
                    })}
                  </AlertDescription>
                </Alert>
              )}

              {data &&
                data.processing_document_count === 0 &&
                data.ready_document_count === 0 && (
                  <Alert className="mb-3">
                    <TriangleAlert className="size-4" />
                    <AlertDescription>
                      {t("noReadyDocsWarning")}
                    </AlertDescription>
                  </Alert>
                )}

              {data &&
                data.processing_document_count === 0 &&
                data.ready_document_count > 0 &&
                data.excluded_document_count > 0 && (
                  <p className="mb-3 text-xs text-amber-600 dark:text-amber-400">
                    {t("excludedDocsNotice", {
                      count: data.excluded_document_count,
                    })}
                  </p>
                )}

              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="snapshot-note" className="text-xs">
                    {t("noteLabel")}
                  </Label>
                  <Textarea
                    id="snapshot-note"
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                    placeholder={t("notePlaceholder")}
                    rows={2}
                    maxLength={2000}
                    disabled={creating || hasPendingWork}
                  />
                </div>

                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-0.5">
                    <Label
                      htmlFor="snapshot-include-vectors"
                      className="text-sm font-normal"
                    >
                      {t("includeVectorsLabel")}
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      {t("includeVectorsHint")}
                    </p>
                  </div>
                  <Switch
                    id="snapshot-include-vectors"
                    checked={includeVectors}
                    onCheckedChange={setIncludeVectors}
                    disabled={creating || hasPendingWork}
                  />
                </div>

                <div className="flex justify-end">
                  <Button
                    size="sm"
                    onClick={() => void handleCreate()}
                    disabled={!canCreate}
                  >
                    {creating ? (
                      <>
                        <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                        {t("creatingButton")}
                      </>
                    ) : (
                      t("createButton")
                    )}
                  </Button>
                </div>
              </div>
            </div>

            {activeOp && (
              <div className="rounded-lg border bg-card p-3">
                <div className="mb-1.5 flex items-center justify-between text-xs">
                  <span className="flex items-center gap-1.5 font-medium">
                    <Loader2 className="size-3.5 animate-spin" />
                    {activeOp.kind === "restore"
                      ? t("operationRestoring")
                      : t("operationCreating")}
                  </span>
                  <span className="text-muted-foreground">{progressPct}%</span>
                </div>
                <Progress value={progressPct} className="h-2" />
              </div>
            )}

            <div className="space-y-2.5">
              <h3 className="text-sm font-medium text-muted-foreground">
                {t("listTitle", { count: data?.snapshots.length ?? 0 })}
              </h3>

              {loading && !data ? (
                <div className="space-y-2">
                  <Skeleton className="h-24 w-full" />
                  <Skeleton className="h-24 w-full" />
                </div>
              ) : !data || data.snapshots.length === 0 ? (
                <div className="rounded-lg border border-dashed p-6 text-center">
                  <p className="text-sm font-medium">{t("emptyTitle")}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t("emptyDescription")}
                  </p>
                </div>
              ) : (
                data.snapshots.map((snapshot) => {
                  const isEditing = editingId === snapshot.id;
                  const docsOpen = Boolean(expandedDocs[snapshot.id]);
                  const isRestoringThis =
                    activeOp?.kind === "restore" &&
                    activeOp.snapshot_id === snapshot.id;
                  const embedding = snapshot.summary.embedding_model;

                  return (
                    <div
                      key={snapshot.id}
                      className="rounded-lg border bg-card p-3.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-medium text-foreground">
                            {formatDateTime(snapshot.created_at)}
                          </span>
                          {snapshot.is_active && (
                            <Badge variant="default" className="text-[11px]">
                              {t("activeBadge")}
                            </Badge>
                          )}
                          {snapshot.status === "creating" && (
                            <Badge variant="secondary" className="text-[11px]">
                              <Loader2 className="mr-1 size-3 animate-spin" />
                              {t("creatingBadge")}
                            </Badge>
                          )}
                          {snapshot.status === "failed" && (
                            <Badge variant="destructive" className="text-[11px]">
                              {t("failedBadge")}
                            </Badge>
                          )}
                          {snapshot.status === "ready" && (
                            <Badge variant="outline" className="text-[11px]">
                              {snapshot.vectors_included
                                ? t("vectorsIncluded")
                                : t("vectorsExcluded")}
                            </Badge>
                          )}
                          {snapshot.size_bytes > 0 && (
                            <span className="text-xs text-muted-foreground">
                              {formatBytes(snapshot.size_bytes)}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5">
                          {snapshot.status === "ready" && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-7 px-2.5 text-xs"
                              disabled={
                                hasPendingWork ||
                                restoring ||
                                (data?.processing_document_count ?? 0) > 0
                              }
                              onClick={() => {
                                setDeleteTarget(null);
                                setRestoreTarget(snapshot);
                              }}
                            >
                              <RotateCcw className="mr-1 size-3" />
                              {isRestoringThis
                                ? t("restoringButton")
                                : t("restoreButton")}
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-7 text-muted-foreground hover:text-destructive"
                            disabled={
                              snapshot.status === "creating" ||
                              isRestoringThis ||
                              deleting
                            }
                            aria-label={t("deleteButton")}
                            title={t("deleteButton")}
                            onClick={() => {
                              setRestoreTarget(null);
                              setDeleteTarget(snapshot);
                            }}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                      </div>

                      <div className="mt-2 space-y-1 text-xs text-muted-foreground">
                        <p>
                          {t("stats", {
                            documents: snapshot.summary.document_count,
                            chunks: snapshot.summary.chunk_count,
                            events: snapshot.summary.event_count,
                          })}
                        </p>
                        {snapshot.summary.excluded_document_count > 0 && (
                          <p className="text-amber-600 dark:text-amber-400">
                            {t("excludedInSnapshot", {
                              count: snapshot.summary.excluded_document_count,
                            })}
                          </p>
                        )}
                        {snapshot.summary.extraction_models.length > 0 && (
                          <p>
                            {t("extractionModels", {
                              models:
                                snapshot.summary.extraction_models.join("、"),
                            })}
                          </p>
                        )}
                        {embedding?.model && (
                          <p>
                            {embedding.dimensions
                              ? t("embeddingModelWithDims", {
                                  model: embedding.model,
                                  dimensions: embedding.dimensions,
                                })
                              : t("embeddingModel", {
                                  model: embedding.model,
                                })}
                          </p>
                        )}
                        {snapshot.status === "failed" &&
                          snapshot.error?.message && (
                            <p className="text-destructive">
                              {snapshot.error.message}
                            </p>
                          )}
                      </div>

                      {snapshot.summary.documents.length > 0 && (
                        <div className="mt-2">
                          <button
                            type="button"
                            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                            onClick={() =>
                              setExpandedDocs((prev) => ({
                                ...prev,
                                [snapshot.id]: !prev[snapshot.id],
                              }))
                            }
                          >
                            {docsOpen ? (
                              <>
                                <ChevronUp className="size-3.5" />
                                {t("hideDocuments")}
                              </>
                            ) : (
                              <>
                                <ChevronDown className="size-3.5" />
                                {t("showDocuments", {
                                  count: snapshot.summary.documents.length,
                                })}
                              </>
                            )}
                          </button>
                          {docsOpen && (
                            <ul className="mt-1.5 max-h-36 space-y-1 overflow-y-auto rounded border bg-muted/30 px-2.5 py-2 text-xs">
                              {snapshot.summary.documents.map((doc, idx) => (
                                <li
                                  key={`${snapshot.id}-${doc.id || idx}`}
                                  className="flex items-center justify-between gap-2"
                                >
                                  <span className="truncate text-foreground">
                                    {doc.filename}
                                  </span>
                                  <span className="shrink-0 text-muted-foreground">
                                    {formatBytes(doc.size_bytes)}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}

                      <div className="mt-2.5 border-t pt-2">
                        {isEditing ? (
                          <div className="space-y-2">
                            <Textarea
                              value={editingNote}
                              onChange={(event) =>
                                setEditingNote(event.target.value)
                              }
                              rows={2}
                              maxLength={2000}
                              disabled={savingNote}
                            />
                            <div className="flex justify-end gap-1.5">
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-xs"
                                onClick={() => setEditingId(null)}
                                disabled={savingNote}
                              >
                                <X className="mr-1 size-3" />
                                {t("cancel")}
                              </Button>
                              <Button
                                size="sm"
                                className="h-7 px-2 text-xs"
                                onClick={() => void handleSaveNote(snapshot.id)}
                                disabled={savingNote}
                              >
                                <Check className="mr-1 size-3" />
                                {t("saveNote")}
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-xs text-foreground/90 whitespace-pre-wrap break-words">
                              {snapshot.note || (
                                <span className="text-muted-foreground">
                                  {t("noNote")}
                                </span>
                              )}
                            </p>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="size-6 shrink-0 text-muted-foreground"
                              aria-label={t("editNote")}
                              title={t("editNote")}
                              onClick={() => {
                                setEditingId(snapshot.id);
                                setEditingNote(snapshot.note || "");
                              }}
                            >
                              <Pencil className="size-3" />
                            </Button>
                          </div>
                        )}
                      </div>
                      {restoreTarget?.id === snapshot.id && (
                        <div className="mt-2.5 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
                          <p className="font-medium text-foreground">
                            {t("restoreConfirmTitle")}
                          </p>
                          <p className="mt-1 text-muted-foreground">
                            {t("restoreConfirmDescription", {
                              currentDocs: currentDocumentCount,
                              snapshotDocs: snapshot.summary.document_count,
                            })}
                          </p>
                          {!snapshot.vectors_included && (
                            <p className="mt-1 text-amber-600 dark:text-amber-400">
                              {t("restoreNoVectorsWarning")}
                            </p>
                          )}
                          <div className="mt-2.5 flex justify-end gap-1.5">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2.5 text-xs"
                              disabled={restoring}
                              onClick={() => setRestoreTarget(null)}
                            >
                              {t("cancel")}
                            </Button>
                            <Button
                              size="sm"
                              className="h-7 px-2.5 text-xs"
                              disabled={restoring}
                              onClick={() => void handleConfirmRestore()}
                            >
                              {restoring ? (
                                <>
                                  <Loader2 className="mr-1 size-3 animate-spin" />
                                  {t("restoringButton")}
                                </>
                              ) : (
                                t("restoreConfirmAction")
                              )}
                            </Button>
                          </div>
                        </div>
                      )}

                      {deleteTarget?.id === snapshot.id && (
                        <div className="mt-2.5 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs">
                          <p className="font-medium text-foreground">
                            {t("deleteConfirmTitle")}
                          </p>
                          <p className="mt-1 text-muted-foreground">
                            {t("deleteConfirmDescription")}
                          </p>
                          <div className="mt-2.5 flex justify-end gap-1.5">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2.5 text-xs"
                              disabled={deleting}
                              onClick={() => setDeleteTarget(null)}
                            >
                              {t("cancel")}
                            </Button>
                            <Button
                              variant="destructive"
                              size="sm"
                              className="h-7 px-2.5 text-xs"
                              disabled={deleting}
                              onClick={() => void handleConfirmDelete()}
                            >
                              {t("deleteConfirmAction")}
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
