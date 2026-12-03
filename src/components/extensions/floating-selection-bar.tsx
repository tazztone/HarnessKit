import { clsx } from "clsx";
import {
  ArrowDownCircle,
  Loader2,
  Power,
  PowerOff,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { isVendorBaseline } from "@/lib/agent-capabilities";
import { collectShippedPacks } from "@/lib/agent-plan";
import type { GroupedExtension, UpdateStatus } from "@/lib/types";
import { useAgentStore } from "@/stores/agent-store";

interface FloatingSelectionBarProps {
  selectedGroups: GroupedExtension[];
  updateStatuses: Map<string, UpdateStatus>;
  updating: boolean;
  hasDetailOpen: boolean;
  disableEscape: boolean;
  onEnable: () => void;
  onDisable: () => void;
  onManageAgents: () => void;
  onUpdateSelected: () => void;
  onDeleteSelected: () => void;
  onClear: () => void;
}

export function FloatingSelectionBar({
  selectedGroups,
  updateStatuses,
  updating,
  hasDetailOpen,
  disableEscape,
  onEnable,
  onDisable,
  onManageAgents,
  onUpdateSelected,
  onDeleteSelected,
  onClear,
}: FloatingSelectionBarProps) {
  const { t } = useTranslation("extensions");
  const { t: tc } = useTranslation("common");
  const agents = useAgentStore((s) => s.agents);

  const count = selectedGroups.length;

  const { enabledCount, disabledCount, updatableCount, allShipped } =
    useMemo(() => {
      const shippedPacks = collectShippedPacks(agents);
      let enabled = 0;
      let disabled = 0;
      let updatable = 0;
      let deletable = 0;
      for (const g of selectedGroups) {
        if (g.enabled) enabled++;
        else disabled++;
        if (
          g.instances.some(
            (inst) =>
              updateStatuses.get(inst.id)?.status === "update_available",
          )
        ) {
          updatable++;
        }
        if (!isVendorBaseline(g.pack, shippedPacks)) {
          deletable++;
        }
      }
      return {
        enabledCount: enabled,
        disabledCount: disabled,
        updatableCount: updatable,
        allShipped: selectedGroups.length > 0 && deletable === 0,
      };
    }, [selectedGroups, updateStatuses, agents]);

  useEffect(() => {
    if (count === 0 || disableEscape) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClear();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [count, disableEscape, onClear]);

  if (count === 0) return null;

  const isMixedStatus = enabledCount > 0 && disabledCount > 0;

  return (
    <div
      className={clsx(
        "pointer-events-none absolute bottom-4 left-0 z-20 flex justify-center px-4 transition-[right] duration-150",
        hasDetailOpen ? "right-96" : "right-0",
      )}
    >
      <div
        role="toolbar"
        aria-label={t("selectionBar.ariaLabel")}
        className="pointer-events-auto animate-fade-in flex max-w-full flex-wrap items-center gap-1.5 rounded-xl border border-border bg-popover/95 px-3 py-2 shadow-xl backdrop-blur-md"
      >
        <div className="flex items-center gap-1.5 pr-1">
          <span className="whitespace-nowrap text-xs font-semibold tabular-nums text-foreground">
            {t("page.selectedCount", { count })}
          </span>
          <button
            type="button"
            onClick={onClear}
            aria-label={tc("actions.cancel")}
            title={t("selectionBar.clearHint")}
            className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X size={13} />
          </button>
        </div>

        <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border" />

        {disabledCount > 0 && (
          <button
            type="button"
            onClick={onEnable}
            aria-label={t("page.enableSelectedAria")}
            className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
          >
            <Power size={12} className="text-primary" />
            {isMixedStatus
              ? t("selectionBar.enableCount", { count: disabledCount })
              : t("page.enable")}
          </button>
        )}

        {enabledCount > 0 && (
          <button
            type="button"
            onClick={onDisable}
            aria-label={t("page.disableSelectedAria")}
            className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
          >
            <PowerOff size={12} className="text-muted-foreground" />
            {isMixedStatus
              ? t("selectionBar.disableCount", { count: enabledCount })
              : t("page.disable")}
          </button>
        )}

        <button
          type="button"
          onClick={onManageAgents}
          className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground shadow-sm transition-colors hover:bg-primary/90"
        >
          <SlidersHorizontal size={12} />
          {t("selectionBar.manageAgents")}
        </button>

        {updatableCount > 0 && (
          <button
            type="button"
            disabled={updating}
            onClick={onUpdateSelected}
            className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-primary/30 bg-primary/10 px-2.5 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/20 disabled:opacity-50"
          >
            {updating ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <ArrowDownCircle size={12} />
            )}
            {updating
              ? t("page.updating")
              : t("selectionBar.updateCount", { count: updatableCount })}
          </button>
        )}

        <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border" />

        <button
          type="button"
          disabled={allShipped}
          title={allShipped ? t("selectionBar.allBuiltInHint") : undefined}
          onClick={onDeleteSelected}
          className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium text-destructive transition-colors hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
        >
          <Trash2 size={12} />
          {t("selectionBar.delete")}
        </button>
      </div>
    </div>
  );
}
