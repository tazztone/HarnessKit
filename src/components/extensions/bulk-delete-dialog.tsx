import { AlertTriangle, Check, Loader2, Trash2, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { extensionDisplayName } from "@/components/extensions/extension-name";
import { AgentMascot } from "@/components/shared/agent-mascot/agent-mascot";
import { KindBadge } from "@/components/shared/kind-badge";
import { ProjectTag } from "@/components/shared/project-tag";
import { Modal } from "@/components/ui/modal";
import {
  type BulkDeletePlan,
  buildBulkDeletePlan,
  collectShippedPacks,
} from "@/lib/agent-plan";
import type { GroupedExtension } from "@/lib/types";
import { useAgentStore } from "@/stores/agent-store";
import { useExtensionStore } from "@/stores/extension-store";

interface DeleteOutcome {
  groupKey: string;
  name: string;
  error?: string;
}

interface DeleteRun {
  plan: BulkDeletePlan;
  results: DeleteOutcome[];
  done: boolean;
}

export function BulkDeleteDialog({
  groups,
  onClose,
  onDone,
}: {
  groups: GroupedExtension[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation("extensions");
  const { t: tc } = useTranslation("common");
  const agents = useAgentStore((s) => s.agents);
  const extensions = useExtensionStore((s) => s.extensions);
  const removeInstancesBatch = useExtensionStore((s) => s.removeInstancesBatch);

  const shippedPacks = useMemo(() => collectShippedPacks(agents), [agents]);
  const plan = useMemo(
    () => buildBulkDeletePlan(groups, extensions, shippedPacks),
    [groups, extensions, shippedPacks],
  );

  const [run, setRun] = useState<DeleteRun | null>(null);
  const stopRef = useRef(false);
  const [stopping, setStopping] = useState(false);

  const cliBinaries = useMemo(
    () => plan.items.flatMap((item) => item.cliBinaryPaths),
    [plan],
  );

  async function start() {
    if (run || plan.items.length === 0) return;
    const snap = plan;
    setRun({ plan: snap, results: [], done: false });
    const byKey = new Map(snap.items.map((i) => [i.group.groupKey, i]));

    await removeInstancesBatch(
      snap.items.map((item) => ({
        key: item.group.groupKey,
        ids: item.instanceIds,
        cliBinaryPaths: item.cliBinaryPaths,
      })),
      {
        onResult: (key, error) => {
          const item = byKey.get(key);
          if (!item) return;
          setRun(
            (r) =>
              r && {
                ...r,
                results: [
                  ...r.results,
                  {
                    groupKey: key,
                    name: extensionDisplayName(
                      item.group.kind,
                      item.group.name,
                    ),
                    error,
                  },
                ],
              },
          );
        },
        shouldStop: () => stopRef.current,
      },
    );

    setRun((r) => r && { ...r, done: true });
  }

  const running = run !== null && !run.done;
  const done = run?.done ?? false;
  const close = done ? onDone : onClose;
  const removedCount = run?.results.filter((r) => !r.error).length ?? 0;
  const failedResults = run?.results.filter((r) => !!r.error) ?? [];
  const notRun = done && run ? run.plan.items.length - run.results.length : 0;

  return (
    <Modal
      onClose={close}
      busy={running}
      ariaLabel={t("bulkDelete.title")}
      containerClassName="flex max-h-[90vh] w-[520px] max-w-[calc(100vw-2rem)] flex-col rounded-xl border border-border bg-background shadow-xl"
    >
      <div className="flex items-center justify-between border-b border-border px-5 py-4">
        <div className="flex items-center gap-2.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-destructive/10 text-destructive">
            <Trash2 size={15} />
          </span>
          <div>
            <h2 className="text-sm font-semibold">
              {t("bulkDelete.heading", { count: plan.items.length })}
            </h2>
            <p className="text-xs text-muted-foreground">
              {t("delete.irreversible")}
            </p>
          </div>
        </div>
        {!running && (
          <button
            type="button"
            onClick={close}
            aria-label={tc("actions.close")}
            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X size={14} />
          </button>
        )}
      </div>

      <div className="space-y-3 overflow-y-auto px-5 py-4">
        {!run && (
          <>
            <p className="text-xs text-muted-foreground">
              {t("bulkDelete.summary", {
                extensions: plan.items.length,
                copies: plan.totalCopies,
              })}
            </p>

            <ul className="max-h-60 space-y-1 overflow-y-auto rounded-lg border border-border bg-muted/20 p-2">
              {plan.items.map(({ group }) => (
                <li
                  key={group.groupKey}
                  className="flex items-center gap-2 rounded-md px-2 py-1 text-xs"
                >
                  <span
                    className="min-w-0 truncate font-medium text-foreground"
                    title={group.name}
                  >
                    {extensionDisplayName(group.kind, group.name)}
                  </span>
                  <ProjectTag scope={group.scope} />
                  <KindBadge kind={group.kind} noTooltip />
                  <span className="ml-auto flex shrink-0 items-center gap-1">
                    {group.agents.map((a) => (
                      <AgentMascot key={a} name={a} size={13} />
                    ))}
                  </span>
                </li>
              ))}
            </ul>

            {cliBinaries.length > 0 && (
              <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
                <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                <span>
                  {t("bulkDelete.cliBinaryWarning", {
                    count: cliBinaries.length,
                    paths: cliBinaries.join(", "),
                  })}
                </span>
              </div>
            )}

            {plan.skippedVendorBaseline.length > 0 && (
              <p className="text-xs text-muted-foreground">
                {t("bulkDelete.skippedBuiltIn", {
                  count: plan.skippedVendorBaseline.length,
                })}
              </p>
            )}
          </>
        )}

        {run && (
          <div className="space-y-3" aria-live="polite">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span className="flex items-center gap-2">
                {!done && <Loader2 size={12} className="animate-spin" />}
                {done
                  ? notRun > 0
                    ? t("bulkInstall.stopped")
                    : t("bulkInstall.done")
                  : stopping
                    ? t("bulkInstall.stopping")
                    : t("bulkDelete.deleting", {
                        done: run.results.length,
                        total: run.plan.items.length,
                      })}
              </span>
              <span className="tabular-nums">
                {run.results.length} / {run.plan.items.length}
              </span>
            </div>
            <div className="h-1 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-destructive transition-[width] duration-300"
                style={{
                  width: `${run.plan.items.length ? (run.results.length / run.plan.items.length) * 100 : 100}%`,
                }}
              />
            </div>

            {done && (
              <div className="space-y-1.5 rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-sm">
                <p className="flex items-center gap-2">
                  <Check size={14} className="shrink-0 text-primary" />
                  <span className="font-medium tabular-nums">
                    {t("bulkDelete.deletedCount", { count: removedCount })}
                  </span>
                  {failedResults.length > 0 && (
                    <span className="text-destructive tabular-nums">
                      ·{" "}
                      {t("bulkInstall.failed", { count: failedResults.length })}
                    </span>
                  )}
                  {notRun > 0 && (
                    <span className="text-muted-foreground tabular-nums">
                      · {t("bulkInstall.notRun", { count: notRun })}
                    </span>
                  )}
                </p>
                {failedResults.length > 0 && (
                  <ul className="space-y-1 pt-1 text-xs">
                    {failedResults.map((r) => (
                      <li key={r.groupKey} className="flex items-center gap-2">
                        <X size={12} className="shrink-0 text-destructive" />
                        <span className="shrink-0 font-medium">{r.name}</span>
                        <span className="min-w-0 truncate text-destructive">
                          {r.error}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
        {done ? (
          <button
            type="button"
            onClick={onDone}
            className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90"
          >
            {t("bulkInstall.done")}
          </button>
        ) : (
          <>
            {running ? (
              <button
                type="button"
                onClick={() => {
                  stopRef.current = true;
                  setStopping(true);
                }}
                disabled={stopping}
                className="rounded-lg px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
              >
                {stopping ? t("bulkInstall.stopping") : t("bulkInstall.stop")}
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground"
              >
                {tc("actions.cancel")}
              </button>
            )}
            <button
              type="button"
              onClick={start}
              disabled={running || plan.items.length === 0}
              className="flex items-center gap-1.5 rounded-lg bg-destructive px-3 py-1.5 text-xs font-medium text-destructive-foreground hover:bg-destructive/90 disabled:opacity-50"
            >
              {running ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Trash2 size={12} />
              )}
              {t("bulkDelete.confirmButton", { count: plan.items.length })}
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}
