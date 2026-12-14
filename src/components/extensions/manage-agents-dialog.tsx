import { clsx } from "clsx";
import {
  AlertTriangle,
  Check,
  Loader2,
  Minus,
  Plus,
  RotateCcw,
  X,
} from "lucide-react";
import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { extensionDisplayName } from "@/components/extensions/extension-name";
import { AgentMascot } from "@/components/shared/agent-mascot/agent-mascot";
import { KindBadge } from "@/components/shared/kind-badge";
import { ProjectTag } from "@/components/shared/project-tag";
import { ScopeTargetField } from "@/components/shared/scope-target-field";
import { Modal } from "@/components/ui/modal";
import {
  type AgentCoverage,
  buildRemovalPlan,
  collectShippedPacks,
  computeAgentCoverage,
  type RemovalItem,
  type RemovalPlan,
  type RemovalSkipReason,
} from "@/lib/agent-plan";
import {
  buildInstallPlan,
  groupBy,
  type InstallItemRef,
  type InstallPair,
  type InstallPlan,
  type InstallSkip,
  type InstallSkipReason,
} from "@/lib/install-plan";
import { api } from "@/lib/invoke";
import {
  type AgentInfo,
  agentDisplayName,
  type ConfigScope,
  type GroupedExtension,
  sortAgents,
} from "@/lib/types";
import { useAgentStore } from "@/stores/agent-store";
import {
  resolveInstallTargetScope,
  scopedName,
} from "@/stores/extension-helpers";
import { useExtensionStore } from "@/stores/extension-store";
import { useScopeStore } from "@/stores/scope-store";

type AgentIntent = "unchanged" | "install" | "remove";

const INSTALL_REASON_KEY = {
  "already-installed": "bulkInstall.reason.alreadyInstalled",
  "kind-unsupported": "bulkInstall.reason.kindUnsupported",
  "hook-unsupported": "bulkInstall.reason.hookUnsupported",
  "mcp-unsupported": "bulkInstall.reason.mcpUnsupported",
  "global-hook-blocked": "bulkInstall.reason.globalHookBlocked",
  "scope-unsupported": "bulkInstall.reason.scopeUnsupported",
  "transport-unsupported": "bulkInstall.reason.transportUnsupported",
  source: "bulkInstall.sourceCopy",
  duplicate: "bulkInstall.reason.includedElsewhere",
  "no-source": "bulkInstall.reason.noSource",
} as const satisfies Record<InstallSkipReason, string>;

const REMOVAL_REASON_KEY = {
  "not-installed": "manageAgents.reason.notInstalled",
  "vendor-baseline": "manageAgents.reason.vendorBaseline",
  "cli-partial-unsupported": "manageAgents.reason.cliPartialUnsupported",
} as const satisfies Record<RemovalSkipReason, string>;

const isSource = (s: InstallSkip) => s.reason === "source";

interface InstallOutcome {
  kind: "install";
  pair: InstallPair;
  error?: string;
}

interface RemovalOutcome {
  kind: "remove";
  item: RemovalItem;
  error?: string;
}

type OpOutcome = InstallOutcome | RemovalOutcome;

interface RunState {
  groups: GroupedExtension[];
  touchedAgents: AgentInfo[];
  installPlan: InstallPlan;
  removalPlan: RemovalPlan;
  results: OpOutcome[];
  done: boolean;
}

/** Next staged intent when clicking an agent tile.
 *  - None installed: unchanged <-> install
 *  - All installed: unchanged <-> remove (or also install when overwrite is on)
 *  - Partially installed: unchanged -> install missing -> remove existing -> unchanged */
function nextAgentIntent(
  current: AgentIntent,
  cov: AgentCoverage | undefined,
  overwrite: boolean,
): AgentIntent {
  if (!cov) return "unchanged";
  const canInstall =
    cov.installableCount > 0 || (overwrite && cov.installedCount > 0);
  const canRemove = cov.removableCount > 0;

  if (cov.installedCount === 0) {
    if (!canInstall) return "unchanged";
    return current === "install" ? "unchanged" : "install";
  }

  if (cov.installedCount === cov.totalCount) {
    if (overwrite) {
      if (current === "unchanged")
        return canRemove ? "remove" : canInstall ? "install" : "unchanged";
      if (current === "remove") return canInstall ? "install" : "unchanged";
      return "unchanged";
    }
    if (!canRemove) return "unchanged";
    return current === "remove" ? "unchanged" : "remove";
  }

  // Partial coverage: cycle unchanged -> install -> remove -> unchanged
  if (current === "unchanged") {
    if (canInstall) return "install";
    if (canRemove) return "remove";
    return "unchanged";
  }
  if (current === "install") {
    return canRemove ? "remove" : "unchanged";
  }
  return "unchanged";
}

export function ManageAgentsDialog({
  groups,
  activeAgentFilter,
  onClose,
  onDone,
}: {
  groups: GroupedExtension[];
  /** Currently active agent filter on the Extensions page, if any. */
  activeAgentFilter?: string | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation("extensions");
  const { t: tc } = useTranslation("common");
  const { t: tm } = useTranslation("marketplace");
  const agents = useAgentStore((s) => s.agents);
  const agentOrder = useAgentStore((s) => s.agentOrder);
  const extensions = useExtensionStore((s) => s.extensions);
  const installPairs = useExtensionStore((s) => s.installPairs);
  const removeInstancesBatch = useExtensionStore((s) => s.removeInstancesBatch);
  const scope = useScopeStore((s) => s.current);
  const agentsLabelId = useId();
  const skipListId = useId();

  const [pickedTarget, setPickedTarget] = useState<ConfigScope | null>(null);
  const target = useMemo(
    () => pickedTarget ?? resolveInstallTargetScope(scope),
    [scope, pickedTarget],
  );

  const detected = useMemo(
    () =>
      sortAgents(
        agents.filter((a) => a.detected && a.enabled),
        agentOrder,
      ),
    [agents, agentOrder],
  );
  const enabledSet = useMemo(
    () => new Set(agents.filter((a) => a.enabled).map((a) => a.name)),
    [agents],
  );
  const shippedPacks = useMemo(() => collectShippedPacks(agents), [agents]);

  const [intents, setIntents] = useState<Map<string, AgentIntent>>(
    () => new Map(),
  );
  const [overwrite, setOverwrite] = useState(false);
  const [run, setRun] = useState<RunState | null>(null);
  const [showSkipped, setShowSkipped] = useState(false);
  const stopRef = useRef(false);
  const [stopping, setStopping] = useState(false);

  const coverage = useMemo(
    () =>
      target && !run
        ? computeAgentCoverage(
            groups,
            detected,
            extensions,
            target,
            shippedPacks,
          )
        : new Map<string, AgentCoverage>(),
    [groups, detected, extensions, target, shippedPacks, run],
  );

  const agentsToInstall = useMemo(
    () =>
      target ? detected.filter((a) => intents.get(a.name) === "install") : [],
    [target, detected, intents],
  );
  const agentsToRemove = useMemo(
    () =>
      target ? detected.filter((a) => intents.get(a.name) === "remove") : [],
    [target, detected, intents],
  );

  const installPlan = useMemo<InstallPlan>(
    () =>
      target && !run && agentsToInstall.length > 0
        ? buildInstallPlan(groups, agentsToInstall, extensions, target, {
            overwrite,
          })
        : { pairs: [], skipped: [] },
    [groups, agentsToInstall, extensions, target, overwrite, run],
  );

  const removalPlan = useMemo<RemovalPlan>(
    () =>
      target && !run && agentsToRemove.length > 0
        ? buildRemovalPlan(
            groups,
            agentsToRemove,
            extensions,
            target,
            shippedPacks,
            enabledSet,
          )
        : { items: [], skipped: [], sharedWarnings: [] },
    [groups, agentsToRemove, extensions, target, shippedPacks, enabledSet, run],
  );

  const stagedCount = agentsToInstall.length + agentsToRemove.length;
  const totalOps = installPlan.pairs.length + removalPlan.items.length;

  // Quick-action helper for the currently filtered agent (e.g. "Remove from Pi")
  const filterAgentCov =
    activeAgentFilter && target ? coverage.get(activeAgentFilter) : undefined;
  const canQuickRemoveFiltered =
    !!activeAgentFilter &&
    !!filterAgentCov &&
    filterAgentCov.removableCount > 0;
  const filteredIsStagedRemove =
    !!activeAgentFilter && intents.get(activeAgentFilter) === "remove";

  function handleScopeChange(nextScope: ConfigScope | null) {
    setPickedTarget(nextScope);
    setIntents(new Map());
  }

  function cycleAgent(agentName: string) {
    const cov = coverage.get(agentName);
    setIntents((prev) => {
      const next = new Map(prev);
      const current = prev.get(agentName) ?? "unchanged";
      const updated = nextAgentIntent(current, cov, overwrite);
      if (updated === "unchanged") next.delete(agentName);
      else next.set(agentName, updated);
      return next;
    });
  }

  async function start() {
    if (run || !target || totalOps === 0) return;
    const touchedSet = new Set([
      ...agentsToInstall.map((a) => a.name),
      ...agentsToRemove.map((a) => a.name),
    ]);
    const touchedAgents = detected.filter((a) => touchedSet.has(a.name));
    const snapInstall = installPlan;
    const snapRemoval = removalPlan;

    setRun({
      groups,
      touchedAgents,
      installPlan: snapInstall,
      removalPlan: snapRemoval,
      results: [],
      done: false,
    });

    // 1. Run installs first (so removing an agent after migrating to a new one
    //    never deletes the source before it was copied!).
    if (snapInstall.pairs.length > 0) {
      let hermesCategory: string | undefined;
      if (snapInstall.pairs.some((p) => p.isHermesSkill)) {
        const cats = await api.listHermesCategories().catch(() => []);
        hermesCategory = cats[0] ?? "local";
      }
      await installPairs(snapInstall.pairs, target, {
        hermesCategory,
        onResult: (pair, outcome) =>
          setRun(
            (r) =>
              r && {
                ...r,
                results: [
                  ...r.results,
                  { kind: "install", pair, error: outcome.error },
                ],
              },
          ),
        shouldStop: () => stopRef.current,
      });
    }

    // 2. Run removals second.
    if (snapRemoval.items.length > 0 && !stopRef.current) {
      const byKey = new Map(snapRemoval.items.map((i) => [i.key, i]));
      await removeInstancesBatch(
        snapRemoval.items.map((item) => ({
          key: item.key,
          ids: [item.extensionId, ...item.extraIds],
        })),
        {
          onResult: (key, error) => {
            const item = byKey.get(key);
            if (!item) return;
            setRun(
              (r) =>
                r && {
                  ...r,
                  results: [...r.results, { kind: "remove", item, error }],
                },
            );
          },
          shouldStop: () => stopRef.current,
        },
      );
    }

    setRun((r) => r && { ...r, done: true });
  }

  const endRef = useRef<HTMLDivElement>(null);
  const landed = run?.results.length ?? 0;
  const runDone = run?.done ?? false;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the counters trigger scrolling the newest item into view.
  useEffect(() => {
    if (!run) return;
    const reduced = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    endRef.current?.scrollIntoView?.({
      block: "nearest",
      behavior: reduced ? "auto" : "smooth",
    });
  }, [landed, runDone]);

  const running = run !== null && !run.done;
  const done = run?.done ?? false;
  const close = done ? onDone : onClose;

  const runTotalOps = run
    ? run.installPlan.pairs.length + run.removalPlan.items.length
    : 0;
  const installedCount =
    run?.results.filter((r) => r.kind === "install" && !r.error).length ?? 0;
  const removedCount =
    run?.results.filter((r) => r.kind === "remove" && !r.error).length ?? 0;
  const failedResults = run?.results.filter((r) => !!r.error) ?? [];
  const failedCount = failedResults.length;
  const notRun = done && run ? runTotalOps - run.results.length : 0;

  const installSkips = useMemo(
    () =>
      run
        ? run.installPlan.skipped.filter(
            (s) => !isSource(s) && s.reason !== "duplicate",
          )
        : [],
    [run],
  );
  const removalSkips = useMemo(
    () =>
      run
        ? run.removalPlan.skipped.filter((s) => s.reason !== "not-installed")
        : [],
    [run],
  );
  const runSkipped = installSkips.length + removalSkips.length;

  const onlyRemovals =
    installPlan.pairs.length === 0 && removalPlan.items.length > 0;
  const onlyInstalls =
    installPlan.pairs.length > 0 && removalPlan.items.length === 0;

  const commitLabel = running
    ? t("manageAgents.applying")
    : onlyInstalls
      ? t("bulkInstall.start", { count: installPlan.pairs.length })
      : onlyRemovals
        ? t("manageAgents.removeCount", { count: removalPlan.items.length })
        : totalOps > 0
          ? t("manageAgents.applyBoth", {
              installs: installPlan.pairs.length,
              removals: removalPlan.items.length,
            })
          : t("manageAgents.applyEmpty");

  return (
    <Modal
      onClose={close}
      busy={running}
      ariaLabel={t("manageAgents.title")}
      containerClassName="flex max-h-[90vh] w-[580px] max-w-[calc(100vw-2rem)] flex-col rounded-xl border border-border bg-background shadow-xl"
    >
      <div className="flex items-center justify-between border-b border-border px-5 py-4">
        <div>
          <h2 className="text-sm font-semibold">{t("manageAgents.title")}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
            {t("manageAgents.subtitle", { count: groups.length })}
          </p>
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

      <div className="space-y-4 overflow-y-auto px-5 py-4">
        {!run && (
          <>
            <ScopeTargetField
              alwaysPick
              value={target}
              onChange={handleScopeChange}
            />

            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span id={agentsLabelId} className="block text-sm font-medium">
                  {t("manageAgents.agentsLabel")}
                </span>
                <div className="flex items-center gap-2">
                  {canQuickRemoveFiltered && activeAgentFilter && (
                    <button
                      type="button"
                      onClick={() =>
                        setIntents((prev) => {
                          const next = new Map(prev);
                          if (next.get(activeAgentFilter) === "remove") {
                            next.delete(activeAgentFilter);
                          } else {
                            next.set(activeAgentFilter, "remove");
                          }
                          return next;
                        })
                      }
                      className={clsx(
                        "flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium transition-colors",
                        filteredIsStagedRemove
                          ? "bg-destructive/15 text-destructive hover:bg-destructive/20"
                          : "border border-destructive/30 text-destructive hover:bg-destructive/10",
                      )}
                    >
                      <Minus size={11} />
                      {filteredIsStagedRemove
                        ? t("manageAgents.undoRemoveFrom", {
                            agent: agentDisplayName(activeAgentFilter),
                          })
                        : t("manageAgents.quickRemoveFrom", {
                            agent: agentDisplayName(activeAgentFilter),
                          })}
                    </button>
                  )}
                  {stagedCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setIntents(new Map())}
                      className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                    >
                      <RotateCcw size={11} />
                      {t("manageAgents.reset")}
                    </button>
                  )}
                </div>
              </div>

              {detected.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t("bulkInstall.noAgents")}
                </p>
              ) : (
                <fieldset
                  aria-labelledby={agentsLabelId}
                  className="flex min-w-0 flex-wrap gap-1.5"
                >
                  {detected.map((a) => {
                    const cov = coverage.get(a.name);
                    const intent = intents.get(a.name) ?? "unchanged";
                    const installed = cov?.installedCount ?? 0;
                    const total = cov?.totalCount ?? groups.length;
                    const allInstalled = total > 0 && installed === total;
                    const partial = installed > 0 && installed < total;
                    const canInstall =
                      (cov?.installableCount ?? 0) > 0 ||
                      (overwrite && installed > 0);
                    const canRemove = (cov?.removableCount ?? 0) > 0;
                    const disabled = !target || (!canInstall && !canRemove);

                    let tooltip: string | undefined;
                    if (!target) {
                      tooltip = tm("detail.selectScopeFirst");
                    } else if (disabled) {
                      if (cov?.hasCliBundle) {
                        tooltip = t("manageAgents.cliFullUninstallHint");
                      } else if (cov?.hasVendorBaseline) {
                        tooltip = t("manageAgents.vendorBaselineHint");
                      } else {
                        tooltip = t("manageAgents.agentUnavailableHint");
                      }
                    } else if (intent === "install") {
                      tooltip = t("manageAgents.tileStagedInstall", {
                        agent: agentDisplayName(a.name),
                      });
                    } else if (intent === "remove") {
                      tooltip = t("manageAgents.tileStagedRemove", {
                        agent: agentDisplayName(a.name),
                      });
                    } else if (allInstalled) {
                      tooltip = t("manageAgents.tileClickToRemove", {
                        agent: agentDisplayName(a.name),
                      });
                    } else if (partial) {
                      tooltip = t("manageAgents.tilePartialHint", {
                        installed,
                        total,
                      });
                    } else {
                      tooltip = t("manageAgents.tileClickToInstall", {
                        agent: agentDisplayName(a.name),
                      });
                    }

                    return (
                      <button
                        key={a.name}
                        type="button"
                        aria-pressed={intent !== "unchanged"}
                        aria-label={agentDisplayName(a.name)}
                        disabled={disabled}
                        title={tooltip}
                        onClick={() => cycleAgent(a.name)}
                        className={clsx(
                          "flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-[background-color,border-color,color] duration-150 disabled:cursor-not-allowed disabled:opacity-45",
                          intent === "install"
                            ? "border-primary/50 bg-primary/15 text-foreground"
                            : intent === "remove"
                              ? "border-destructive/50 bg-destructive/10 text-destructive"
                              : allInstalled
                                ? "border-primary/25 bg-primary/5 text-foreground hover:border-destructive/40 hover:bg-destructive/5"
                                : partial
                                  ? "border-border bg-card text-foreground hover:border-ring hover:bg-accent/50"
                                  : "border-border bg-muted/30 text-muted-foreground hover:border-ring hover:bg-accent/50 hover:text-foreground",
                        )}
                      >
                        <AgentMascot name={a.name} size={14} />
                        <span
                          className={clsx(
                            intent === "remove" && "line-through",
                          )}
                        >
                          {agentDisplayName(a.name)}
                        </span>
                        {intent === "install" ? (
                          <Plus
                            size={12}
                            className="shrink-0 text-primary"
                            aria-hidden="true"
                          />
                        ) : intent === "remove" ? (
                          <Minus
                            size={12}
                            className="shrink-0 text-destructive"
                            aria-hidden="true"
                          />
                        ) : allInstalled ? (
                          <Check
                            size={12}
                            className="shrink-0 text-primary"
                            aria-hidden="true"
                          />
                        ) : partial ? (
                          <span className="text-[11px] tabular-nums text-muted-foreground">
                            {installed}/{total}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </fieldset>
              )}

              <p className="text-xs text-muted-foreground">
                {t("manageAgents.legendHint")}
              </p>
            </div>

            {removalPlan.sharedWarnings.length > 0 && (
              <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2.5 text-xs text-warning">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                <div className="space-y-1">
                  <p className="font-medium">
                    {t("manageAgents.sharedPathWarningTitle", {
                      count: removalPlan.sharedWarnings.length,
                      agents: [
                        ...new Set(
                          removalPlan.sharedWarnings.flatMap(
                            (w) => w.affectedAgents,
                          ),
                        ),
                      ]
                        .map(agentDisplayName)
                        .join(", "),
                    })}
                  </p>
                  <p className="opacity-90">
                    {removalPlan.sharedWarnings
                      .slice(0, 3)
                      .map((w) => w.extensionName)
                      .join(", ")}
                    {removalPlan.sharedWarnings.length > 3
                      ? ` ${t("manageAgents.andMore", { count: removalPlan.sharedWarnings.length - 3 })}`
                      : ""}
                  </p>
                </div>
              </div>
            )}

            {installPlan.pairs.some((p) => p.isHermesSkill) && (
              <p className="text-xs text-muted-foreground">
                {t("bulkInstall.hermesNote")}
              </p>
            )}
          </>
        )}

        {run && (
          <div className="space-y-4">
            <div aria-live="polite">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span className="flex items-center gap-2">
                  {!done && <Loader2 size={12} className="animate-spin" />}
                  {done
                    ? notRun > 0
                      ? t("bulkInstall.stopped")
                      : t("bulkInstall.done")
                    : stopping
                      ? t("bulkInstall.stopping")
                      : t("manageAgents.runningProgress", {
                          done: run.results.length,
                          total: runTotalOps,
                        })}
                </span>
                <span className="tabular-nums" aria-hidden="true">
                  {run.results.length} / {runTotalOps}
                </span>
              </div>
              <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary transition-[width] duration-300"
                  style={{
                    width: `${runTotalOps ? (run.results.length / runTotalOps) * 100 : 100}%`,
                  }}
                />
              </div>
            </div>

            <RunRows run={run} />

            {done && (
              <div
                className="animate-fade-in space-y-1.5 rounded-lg border border-border bg-muted/30 px-3 py-2.5"
                aria-live="polite"
              >
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                  <Check size={14} className="shrink-0 text-primary" />
                  {installedCount > 0 && (
                    <span className="font-medium tabular-nums">
                      {t("bulkInstall.installed", { count: installedCount })}
                    </span>
                  )}
                  {removedCount > 0 && (
                    <span className="font-medium tabular-nums">
                      {installedCount > 0 ? "· " : ""}
                      {t("manageAgents.removed", { count: removedCount })}
                    </span>
                  )}
                  {installedCount === 0 &&
                    removedCount === 0 &&
                    failedCount === 0 && (
                      <span className="font-medium">
                        {t("manageAgents.nothingChanged")}
                      </span>
                    )}
                  {failedCount > 0 && (
                    <span className="text-destructive tabular-nums">
                      · {t("bulkInstall.failed", { count: failedCount })}
                    </span>
                  )}
                  {notRun > 0 && (
                    <span className="text-muted-foreground tabular-nums">
                      · {t("bulkInstall.notRun", { count: notRun })}
                    </span>
                  )}
                  {runSkipped > 0 && (
                    <span className="text-muted-foreground">
                      ·{" "}
                      <button
                        type="button"
                        onClick={() => setShowSkipped((v) => !v)}
                        aria-expanded={showSkipped}
                        aria-controls={skipListId}
                        className="underline decoration-dotted underline-offset-2 hover:text-foreground"
                      >
                        {t("bulkInstall.planSkipped", { count: runSkipped })}
                      </button>
                    </span>
                  )}
                </p>

                {failedCount > 0 && (
                  <ul className="space-y-1 pt-1 text-xs">
                    {failedResults.map((r) => {
                      const key =
                        r.kind === "install"
                          ? `in:${r.pair.sourceId}:${r.pair.targetAgent}`
                          : `rm:${r.item.key}`;
                      const label =
                        r.kind === "install"
                          ? `${itemLabel(run.groups, r.pair)} → ${agentDisplayName(r.pair.targetAgent)}`
                          : `${r.item.name} − ${r.item.targetAgents.map(agentDisplayName).join(", ")}`;
                      return (
                        <li key={key} className="flex items-center gap-2">
                          <X size={12} className="shrink-0 text-destructive" />
                          <span className="shrink-0 font-medium">{label}</span>
                          <span
                            className="min-w-0 truncate text-destructive"
                            title={r.error}
                          >
                            {r.error}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}

                {showSkipped && runSkipped > 0 && (
                  <dl
                    id={skipListId}
                    className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 pt-1 text-xs"
                  >
                    {[
                      ...groupBy(
                        installSkips,
                        (s) => `${s.groupKey}\0${s.itemName ?? ""}`,
                      ),
                    ].map(([key, items]) => (
                      <Fragment key={`in:${key}`}>
                        <dt className="font-medium text-foreground">
                          {itemLabel(run.groups, items[0])}
                        </dt>
                        <dd className="text-muted-foreground">
                          {items
                            .map(
                              (s) =>
                                `${agentDisplayName(s.targetAgent)}: ${t(INSTALL_REASON_KEY[s.reason])}`,
                            )
                            .join(" · ")}
                        </dd>
                      </Fragment>
                    ))}
                    {removalSkips.map((s) => {
                      const g = run.groups.find(
                        (x) => x.groupKey === s.groupKey,
                      );
                      return (
                        <Fragment key={`rm:${s.groupKey}:${s.targetAgent}`}>
                          <dt className="font-medium text-foreground">
                            {g
                              ? scopedName(
                                  extensionDisplayName(g.kind, g.name),
                                  g.scope,
                                )
                              : s.groupKey}
                          </dt>
                          <dd className="text-muted-foreground">
                            {agentDisplayName(s.targetAgent)}:{" "}
                            {t(REMOVAL_REASON_KEY[s.reason])}
                          </dd>
                        </Fragment>
                      );
                    })}
                  </dl>
                )}
              </div>
            )}
            <div ref={endRef} />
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
            {!run && (
              <label
                className="mr-auto flex items-center gap-2 text-xs text-foreground"
                title={t("bulkInstall.overwriteHint")}
              >
                <input
                  type="checkbox"
                  checked={overwrite}
                  onChange={(e) => setOverwrite(e.target.checked)}
                  disabled={!target}
                  className="accent-primary"
                />
                {t("bulkInstall.overwrite")}
              </label>
            )}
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
              disabled={running || totalOps === 0}
              className={clsx(
                "flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50",
                onlyRemovals
                  ? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  : "bg-primary text-primary-foreground hover:bg-primary/90",
              )}
            >
              {running && <Loader2 size={12} className="animate-spin" />}
              {commitLabel}
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}

function itemLabel(groups: GroupedExtension[], ref: InstallItemRef): string {
  const g = groups.find((x) => x.groupKey === ref.groupKey);
  const name = g
    ? scopedName(extensionDisplayName(g.kind, g.name), g.scope)
    : ref.groupKey;
  return ref.itemName ? `${name} / ${ref.itemName}` : name;
}

function RunRows({ run }: { run: RunState }) {
  return (
    <ul className="space-y-1">
      {run.groups.map((g) => (
        <li
          key={g.groupKey}
          className="flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-xs"
        >
          <span
            className="min-w-[6rem] max-w-[14rem] truncate font-medium"
            title={g.name}
          >
            {extensionDisplayName(g.kind, g.name)}
          </span>
          <ProjectTag scope={g.scope} />
          <KindBadge kind={g.kind} noTooltip />
          <span className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5">
            {run.touchedAgents.map((a) => {
              const inPairs = run.installPlan.pairs.filter(
                (p) => p.groupKey === g.groupKey && p.targetAgent === a.name,
              );
              const rmItems = run.removalPlan.items.filter(
                (item) =>
                  item.groupKey === g.groupKey &&
                  item.targetAgents.includes(a.name),
              );
              if (inPairs.length === 0 && rmItems.length === 0) return null;

              const inRes = run.results.filter(
                (r): r is InstallOutcome =>
                  r.kind === "install" && inPairs.includes(r.pair),
              );
              const rmRes = run.results.filter(
                (r): r is RemovalOutcome =>
                  r.kind === "remove" && rmItems.includes(r.item),
              );
              const failed = [...inRes, ...rmRes].find((r) => r.error);
              const installed = inRes.some((r) => !r.error);
              const removed = rmRes.some((r) => !r.error);

              return (
                <span
                  key={a.name}
                  title={[agentDisplayName(a.name), failed?.error]
                    .filter(Boolean)
                    .join(" · ")}
                  className={clsx(
                    "relative inline-flex rounded-full",
                    !installed && !removed && "opacity-30",
                    removed && "opacity-40 grayscale",
                    installed && "animate-scale-in",
                  )}
                >
                  <AgentMascot name={a.name} size={14} />
                  {removed && !failed && (
                    <span
                      aria-hidden="true"
                      className="absolute -right-0.5 -top-0.5 flex h-2.5 w-2.5 items-center justify-center rounded-full bg-destructive text-destructive-foreground ring-1 ring-background"
                    >
                      <Minus size={7} strokeWidth={3} />
                    </span>
                  )}
                  {failed && (
                    <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-destructive ring-1 ring-background" />
                  )}
                </span>
              );
            })}
          </span>
        </li>
      ))}
    </ul>
  );
}
