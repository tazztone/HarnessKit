import { AlertTriangle, Info, Loader2, Trash2, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { extensionDisplayName } from "@/components/extensions/extension-name";
import { AgentMascot } from "@/components/shared/agent-mascot/agent-mascot";
import { KindBadge } from "@/components/shared/kind-badge";
import { ProjectTag } from "@/components/shared/project-tag";
import { Modal } from "@/components/ui/modal";
import type { AgentCleanupAnalysis } from "@/lib/agent-plan";
import { agentDisplayName } from "@/lib/types";
import { useExtensionStore } from "@/stores/extension-store";
import { toast } from "@/stores/toast-store";

interface DisableAgentDialogProps {
  agentName: string;
  analysis: AgentCleanupAnalysis;
  onDisableOnly: () => Promise<void>;
  onDisableAfterCleanup: () => Promise<void>;
  onClose: () => void;
}

export function DisableAgentDialog({
  agentName,
  analysis,
  onDisableOnly,
  onDisableAfterCleanup,
  onClose,
}: DisableAgentDialogProps) {
  const { t } = useTranslation("settings");
  const { t: tc } = useTranslation("common");
  const removeInstancesBatch = useExtensionStore((s) => s.removeInstancesBatch);

  const [busyMode, setBusyMode] = useState<"disable" | "uninstall" | null>(
    null,
  );
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);

  const displayAgent = agentDisplayName(agentName);
  const exclusiveCount = analysis.exclusive.length;
  const sharedCount = analysis.shared.length;
  const vendorCount = analysis.vendorBaseline.length;
  const busy = busyMode !== null;

  const sharedAgentsLabel = analysis.sharedAgents
    .map(agentDisplayName)
    .join(", ");

  async function handleDisableOnly() {
    if (busy) return;
    setBusyMode("disable");
    try {
      await onDisableOnly();
      onClose();
    } finally {
      setBusyMode(null);
    }
  }

  async function handleDisableAndUninstall() {
    if (busy || exclusiveCount === 0) return;
    setBusyMode("uninstall");
    setProgress({ done: 0, total: exclusiveCount });

    let succeeded = 0;
    let failed = 0;

    try {
      await removeInstancesBatch(
        analysis.exclusive.map((ext) => ({
          key: ext.id,
          ids: [ext.id],
        })),
        {
          onResult: (_key, error) => {
            if (error) failed++;
            else succeeded++;
            setProgress((p) => (p ? { ...p, done: p.done + 1 } : null));
          },
        },
      );

      await onDisableAfterCleanup();

      if (failed > 0) {
        toast.warning(
          t("disableAgent.partialToast", {
            agent: displayAgent,
            removed: succeeded,
            failed,
          }),
        );
      } else {
        toast.success(
          t("disableAgent.removedToast", {
            agent: displayAgent,
            count: succeeded,
          }),
        );
      }
      onClose();
    } finally {
      setBusyMode(null);
      setProgress(null);
    }
  }

  return (
    <Modal
      onClose={onClose}
      busy={busy}
      ariaLabel={t("disableAgent.title", { agent: displayAgent })}
      containerClassName="flex max-h-[90vh] w-[500px] max-w-[calc(100vw-2rem)] flex-col rounded-xl border border-border bg-background shadow-xl"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border px-5 py-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/40">
            <AgentMascot name={agentName} size={22} />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-foreground truncate">
              {t("disableAgent.title", { agent: displayAgent })}
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              {t("disableAgent.subtitle")}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={busy}
          aria-label={tc("actions.close")}
          className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 transition-colors cursor-pointer"
        >
          <X size={16} />
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3.5">
        {exclusiveCount > 0 ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-foreground">
                {t("disableAgent.exclusiveHeading", {
                  agent: displayAgent,
                  count: exclusiveCount,
                })}
              </p>
              <span className="text-[11px] text-muted-foreground tabular-nums">
                {exclusiveCount}
              </span>
            </div>
            <div className="max-h-44 overflow-y-auto overscroll-contain rounded-lg border border-border bg-card divide-y divide-border/60">
              {analysis.exclusive.map((ext) => (
                <div
                  key={ext.id}
                  className="flex items-center gap-2 px-3 py-1.5 text-xs"
                >
                  <KindBadge kind={ext.kind} />
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                    {extensionDisplayName(ext.kind, ext.name)}
                  </span>
                  {ext.scope.type !== "global" && (
                    <ProjectTag scope={ext.scope} />
                  )}
                </div>
              ))}
            </div>
            <p className="text-[11px] text-muted-foreground">
              {t("disableAgent.exclusiveHint")}
            </p>
          </div>
        ) : (
          <div className="rounded-lg border border-border bg-muted/30 px-3.5 py-2.5 text-xs text-muted-foreground">
            {t("disableAgent.noExclusive", { agent: displayAgent })}
          </div>
        )}

        {sharedCount > 0 && (
          <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/30 px-3.5 py-2.5 text-xs text-muted-foreground">
            <Info size={14} className="shrink-0 mt-0.5 text-foreground/70" />
            <p className="leading-relaxed">
              {sharedAgentsLabel
                ? t("disableAgent.sharedNoteWithAgents", {
                    count: sharedCount,
                    agents: sharedAgentsLabel,
                  })
                : t("disableAgent.sharedNoteGeneric", { count: sharedCount })}
            </p>
          </div>
        )}

        {vendorCount > 0 && (
          <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/20 px-3.5 py-2 text-[11px] text-muted-foreground">
            <AlertTriangle size={13} className="shrink-0 mt-0.5" />
            <span>
              {t("disableAgent.vendorNote", {
                agent: displayAgent,
                count: vendorCount,
              })}
            </span>
          </div>
        )}

        {progress && (
          <div className="space-y-1.5 pt-1">
            <div className="flex items-center justify-between text-xs text-muted-foreground tabular-nums">
              <span className="inline-flex items-center gap-1.5">
                <Loader2 size={12} className="animate-spin" />
                {t("disableAgent.removingProgress", {
                  done: progress.done,
                  total: progress.total,
                })}
              </span>
              <span>
                {Math.round(
                  (progress.done / Math.max(progress.total, 1)) * 100,
                )}
                %
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full bg-destructive transition-[width] duration-200"
                style={{
                  width: `${(progress.done / Math.max(progress.total, 1)) * 100}%`,
                }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3.5">
        <button
          type="button"
          onClick={onClose}
          disabled={busy}
          className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 transition-colors cursor-pointer whitespace-nowrap"
        >
          {tc("actions.cancel")}
        </button>

        <button
          type="button"
          onClick={handleDisableOnly}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-40 transition-colors cursor-pointer whitespace-nowrap"
        >
          {busyMode === "disable" && (
            <Loader2 size={12} className="animate-spin" />
          )}
          {exclusiveCount > 0
            ? t("disableAgent.disableOnly")
            : t("disableAgent.disableConfirm", { agent: displayAgent })}
        </button>

        {exclusiveCount > 0 && (
          <button
            type="button"
            onClick={handleDisableAndUninstall}
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg bg-destructive px-3 py-1.5 text-xs font-medium text-destructive-foreground shadow-sm hover:bg-destructive/90 disabled:opacity-40 transition-colors cursor-pointer whitespace-nowrap tabular-nums"
          >
            {busyMode === "uninstall" ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <Trash2 size={12} />
            )}
            {t("disableAgent.disableAndUninstall", { count: exclusiveCount })}
          </button>
        )}
      </div>
    </Modal>
  );
}
