import { ArrowDownCircle, Loader2, Shield, Trash2, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { KindBadge } from "@/components/shared/kind-badge";
import { TrustBadge } from "@/components/shared/trust-badge";
import type { GroupedExtension, UpdateStatus } from "@/lib/types";
import { toast } from "@/stores/toast-store";
import { extensionDisplayName } from "./extension-name";

interface DetailHeaderProps {
  group: GroupedExtension;
  updateStatuses: Map<string, UpdateStatus>;
  updateExtension: (id: string) => Promise<boolean>;
  onDelete?: () => void;
  deleteDisabled?: boolean;
  deleteDisabledTip?: string;
  onClose: () => void;
}

export function DetailHeader({
  group,
  updateStatuses,
  updateExtension,
  onDelete,
  deleteDisabled = false,
  deleteDisabledTip,
  onClose,
}: DetailHeaderProps) {
  const { t } = useTranslation("extensions");
  const navigate = useNavigate();
  const [updating, setUpdating] = useState(false);

  return (
    <div className="shrink-0 flex items-start justify-between gap-3 border-b border-border px-5 py-4">
      {/* min-w-0 lets a long name wrap instead of pushing Close off-panel */}
      <div className="min-w-0 flex-1">
        <h3
          className="line-clamp-3 wrap-anywhere text-lg font-semibold"
          title={group.name}
        >
          {extensionDisplayName(group.kind, group.name)}
        </h3>
        <div className="mt-1 flex items-center gap-2">
          <KindBadge kind={group.kind} />
          {group.trust_score != null && (
            <TrustBadge score={group.trust_score} size="sm" />
          )}
          {group.trust_score != null && (
            <button
              onClick={() => navigate(`/audit?ext=${group.instances[0].id}`)}
              className="flex items-center gap-1 rounded-md px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors"
              title={t("header.viewAuditTooltip")}
            >
              <Shield size={12} />
              {t("header.viewAudit")}
            </button>
          )}
          {(() => {
            const hasUpdate = group.instances.some(
              (inst) =>
                updateStatuses.get(inst.id)?.status === "update_available",
            );
            if (!hasUpdate) return null;
            const handleUpdate = async () => {
              setUpdating(true);
              try {
                const inst = group.instances.find(
                  (i) =>
                    updateStatuses.get(i.id)?.status === "update_available",
                );
                if (inst) {
                  const skipped = await updateExtension(inst.id);
                  if (!skipped)
                    toast.success(t("header.updated", { name: group.name }));
                }
              } catch (e: unknown) {
                const msg = e instanceof Error ? e.message : String(e);
                toast.error(t("header.updateFailed", { msg }));
              } finally {
                setUpdating(false);
              }
            };
            return (
              <button
                onClick={handleUpdate}
                disabled={updating}
                className="flex items-center gap-1 rounded-md bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary hover:bg-primary/20 transition-colors disabled:opacity-50"
              >
                {updating ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <ArrowDownCircle size={12} />
                )}
                {updating ? t("page.updating") : t("header.update")}
              </button>
            );
          })()}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {onDelete && (
          <button
            type="button"
            onClick={onDelete}
            disabled={deleteDisabled}
            aria-disabled={deleteDisabled}
            aria-label={t("detail.deleteButton")}
            title={
              deleteDisabled ? deleteDisabledTip : t("header.deleteTooltip")
            }
            className="rounded-lg p-2 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
          >
            <Trash2 size={16} />
          </button>
        )}
        <button
          onClick={onClose}
          aria-label={t("header.close")}
          className="shrink-0 rounded-lg p-2 text-muted-foreground hover:text-foreground"
        >
          <X size={18} />
        </button>
      </div>
    </div>
  );
}
