import { installBlockReason, isVendorBaseline } from "@/lib/agent-capabilities";
import {
  type AgentInfo,
  type ConfigScope,
  type Extension,
  type ExtensionKind,
  type GroupedExtension,
  instanceDir,
  sharesKindAndName,
  sortAgentNames,
} from "@/lib/types";
import { findCliChildren, inScope } from "@/stores/extension-helpers";

/** Coverage summary for a single agent across a set of selected groups in a scope. */
export interface AgentCoverage {
  agentName: string;
  installedCount: number;
  totalCount: number;
  removableCount: number;
  installableCount: number;
  /** Other enabled agents that share an on-disk directory with this agent's
   *  removable copies across the selected groups. */
  sharedWithAgents: string[];
  hasCliBundle: boolean;
  hasVendorBaseline: boolean;
}

export interface RemovalItem {
  /** Stable key for tracking progress/results. */
  key: string;
  groupKey: string;
  name: string;
  kind: ExtensionKind;
  /** Agents being removed that this delete operation covers (multiple when
   *  several removed agents share one physical skill directory). */
  targetAgents: string[];
  /** Primary extension ID passed to `delete_extension`. */
  extensionId: string;
  /** Additional instance IDs covered by this item (non-shared multi-instance cases). */
  extraIds: string[];
  dirPath: string | null;
  /** Other enabled agents NOT being removed that share the same physical dir
   *  and will also lose this copy due to canonical-sibling cascade. */
  sharedWithUnselected: string[];
}

export type RemovalSkipReason =
  | "not-installed"
  | "vendor-baseline"
  | "cli-partial-unsupported";

export interface RemovalSkip {
  groupKey: string;
  targetAgent: string;
  reason: RemovalSkipReason;
}

export interface SharedRemovalWarning {
  dirPath: string;
  extensionName: string;
  affectedAgents: string[];
}

export interface RemovalPlan {
  items: RemovalItem[];
  skipped: RemovalSkip[];
  sharedWarnings: SharedRemovalWarning[];
}

export interface BulkDeleteGroupItem {
  group: GroupedExtension;
  instanceIds: string[];
  cliBinaryPaths: string[];
  childCount: number;
}

export interface BulkDeletePlan {
  items: BulkDeleteGroupItem[];
  skippedVendorBaseline: GroupedExtension[];
  totalCopies: number;
}

export interface AgentCleanupAnalysis {
  /** Agent-exclusive removable extensions (safe to delete without touching
   *  other enabled agents). */
  exclusive: Extension[];
  /** Extensions whose physical path is shared with at least one other enabled
   *  agent (e.g. ~/.agents/skills) — kept intact during agent disable. */
  shared: Extension[];
  /** Distinct other enabled agents sharing those paths. */
  sharedAgents: string[];
  /** Built-in vendor baseline extensions shipped with the agent. */
  vendorBaseline: Extension[];
}

/** Collect all vendor baseline pack names across all known agents. */
export function collectShippedPacks(agents: readonly AgentInfo[]): Set<string> {
  const out = new Set<string>();
  for (const a of agents) {
    for (const p of a.capabilities?.vendor_baseline_packs ?? []) {
      out.add(p);
    }
  }
  return out;
}

/** Find matching instances in `targetScope` for `group` held by `agentName`. */
function findAgentCopiesInScope(
  group: GroupedExtension,
  agentName: string,
  inTarget: Extension[],
): Extension[] {
  const template = group.instances[0];
  if (!template) return [];
  return inTarget.filter(
    (e) => sharesKindAndName(e, template) && e.agents.includes(agentName),
  );
}

/** Other enabled agents holding a copy at the exact same physical `dirPath`. */
export function findSiblingAgentsSharingDir(
  dirPath: string | null,
  excludeAgents: ReadonlySet<string>,
  extensions: readonly Extension[],
  enabledAgents: ReadonlySet<string>,
): string[] {
  if (!dirPath) return [];
  const others = new Set<string>();
  for (const ext of extensions) {
    if (instanceDir(ext) !== dirPath) continue;
    for (const agent of ext.agents) {
      if (!excludeAgents.has(agent) && enabledAgents.has(agent)) {
        others.add(agent);
      }
    }
  }
  return sortAgentNames([...others]);
}

/** Compute per-agent installation & removability coverage for the Manage Agents
 *  grid so every agent tile can show exact state (all / partial / none). */
export function computeAgentCoverage(
  groups: readonly GroupedExtension[],
  detectedAgents: readonly AgentInfo[],
  extensions: readonly Extension[],
  target: ConfigScope,
  shippedPacks: ReadonlySet<string>,
): Map<string, AgentCoverage> {
  const inTarget = inScope([...extensions], target);
  const enabledSet = new Set(
    detectedAgents.filter((a) => a.enabled).map((a) => a.name),
  );
  const result = new Map<string, AgentCoverage>();

  for (const agent of detectedAgents) {
    let installedCount = 0;
    let removableCount = 0;
    let installableCount = 0;
    let hasCliBundle = false;
    let hasVendorBaseline = false;
    const sharedSet = new Set<string>();

    for (const group of groups) {
      const copies = findAgentCopiesInScope(group, agent.name, inTarget);
      const isInstalled = copies.length > 0;
      const shipped = isVendorBaseline(group.pack, shippedPacks);

      if (isInstalled) {
        installedCount++;
        if (group.kind === "cli") {
          hasCliBundle = true;
        } else if (shipped) {
          hasVendorBaseline = true;
        } else {
          removableCount++;
          for (const copy of copies) {
            const dir = instanceDir(copy);
            const siblings = findSiblingAgentsSharingDir(
              dir,
              new Set([agent.name]),
              inTarget,
              enabledSet,
            );
            for (const s of siblings) sharedSet.add(s);
          }
        }
      } else {
        const block = installBlockReason(
          agent,
          group.kind,
          target,
          group.instances[0]?.mcp_transport,
        );
        if (!block) installableCount++;
      }
    }

    result.set(agent.name, {
      agentName: agent.name,
      installedCount,
      totalCount: groups.length,
      removableCount,
      installableCount,
      sharedWithAgents: sortAgentNames([...sharedSet]),
      hasCliBundle,
      hasVendorBaseline,
    });
  }

  return result;
}

/** Build a deduplicated, shared-path-aware removal plan for removing
 *  `groups` from `targetAgents` at `target` scope. */
export function buildRemovalPlan(
  groups: readonly GroupedExtension[],
  targetAgents: readonly AgentInfo[],
  extensions: readonly Extension[],
  target: ConfigScope,
  shippedPacks: ReadonlySet<string>,
  allEnabledAgents: ReadonlySet<string>,
): RemovalPlan {
  const items: RemovalItem[] = [];
  const skipped: RemovalSkip[] = [];
  const inTarget = inScope([...extensions], target);
  const removingSet = new Set(targetAgents.map((a) => a.name));
  // Deduplicate shared physical skill dirs across multiple removed agents so
  // removing e.g. both Pi and Codex from ~/.agents/skills/foo issues one delete
  // while still marking both mascots as covered.
  const bySharedDir = new Map<string, RemovalItem>();
  const warningByDir = new Map<string, SharedRemovalWarning>();

  for (const group of groups) {
    const shipped = isVendorBaseline(group.pack, shippedPacks);
    for (const agent of targetAgents) {
      const copies = findAgentCopiesInScope(group, agent.name, inTarget);
      if (copies.length === 0) {
        skipped.push({
          groupKey: group.groupKey,
          targetAgent: agent.name,
          reason: "not-installed",
        });
        continue;
      }
      if (group.kind === "cli") {
        skipped.push({
          groupKey: group.groupKey,
          targetAgent: agent.name,
          reason: "cli-partial-unsupported",
        });
        continue;
      }
      if (shipped) {
        skipped.push({
          groupKey: group.groupKey,
          targetAgent: agent.name,
          reason: "vendor-baseline",
        });
        continue;
      }

      const primary = copies[0];
      const dir = group.kind === "skill" ? instanceDir(primary) : null;
      const sharedKey = dir ? `${group.groupKey}\0${dir}` : null;

      if (sharedKey && bySharedDir.has(sharedKey)) {
        const existing = bySharedDir.get(sharedKey);
        if (existing && !existing.targetAgents.includes(agent.name)) {
          existing.targetAgents.push(agent.name);
        }
        continue;
      }

      const sharedWithUnselected =
        group.kind === "skill"
          ? findSiblingAgentsSharingDir(
              dir,
              removingSet,
              inTarget,
              allEnabledAgents,
            )
          : [];

      const item: RemovalItem = {
        key: sharedKey
          ? `rm-dir:${sharedKey}`
          : `rm:${group.groupKey}:${agent.name}:${primary.id}`,
        groupKey: group.groupKey,
        name: group.name,
        kind: group.kind,
        targetAgents: [agent.name],
        extensionId: primary.id,
        extraIds: copies.slice(1).map((c) => c.id),
        dirPath: dir,
        sharedWithUnselected,
      };
      items.push(item);
      if (sharedKey) bySharedDir.set(sharedKey, item);

      if (dir && sharedWithUnselected.length > 0 && !warningByDir.has(dir)) {
        warningByDir.set(dir, {
          dirPath: dir,
          extensionName: group.name,
          affectedAgents: sharedWithUnselected,
        });
      }
    }
  }

  return {
    items,
    skipped,
    sharedWarnings: [...warningByDir.values()],
  };
}

/** Plan a full delete of the selected groups across all their instances (used
 *  by the floating bar's Delete button). Vendor-baseline groups are skipped. */
export function buildBulkDeletePlan(
  groups: readonly GroupedExtension[],
  extensions: readonly Extension[],
  shippedPacks: ReadonlySet<string>,
): BulkDeletePlan {
  const items: BulkDeleteGroupItem[] = [];
  const skippedVendorBaseline: GroupedExtension[] = [];
  let totalCopies = 0;

  for (const group of groups) {
    if (isVendorBaseline(group.pack, shippedPacks)) {
      skippedVendorBaseline.push(group);
      continue;
    }

    if (group.kind === "cli") {
      const children = findCliChildren(
        [...extensions],
        group.instances[0]?.id,
        group.pack,
      );
      const idSet = new Set<string>();
      for (const c of children) idSet.add(c.id);
      for (const i of group.instances) idSet.add(i.id);
      const cliBinaryPaths = group.instances
        .map((i) => i.cli_meta?.binary_path)
        .filter((p): p is string => !!p);
      items.push({
        group,
        instanceIds: [...idSet],
        cliBinaryPaths,
        childCount: children.length,
      });
      totalCopies += idSet.size;
    } else {
      const instanceIds = group.instances.map((i) => i.id);
      items.push({
        group,
        instanceIds,
        cliBinaryPaths: [],
        childCount: 0,
      });
      totalCopies += instanceIds.length;
    }
  }

  return { items, skippedVendorBaseline, totalCopies };
}

/** Partition all extensions held by `agentName` into exclusive (safe to
 *  uninstall when disabling the agent), shared (used by other enabled agents,
 *  kept untouched), and vendor-baseline (shipped with the agent). */
export function analyzeAgentCleanup(
  agentName: string,
  extensions: readonly Extension[],
  allAgents: readonly AgentInfo[],
): AgentCleanupAnalysis {
  const shippedPacks = collectShippedPacks(allAgents);
  const otherEnabledAgents = new Set(
    allAgents
      .filter((a) => a.enabled && a.name !== agentName)
      .map((a) => a.name),
  );

  // Collect every physical skill directory read by another enabled agent.
  const otherAgentDirs = new Map<string, Set<string>>();
  for (const ext of extensions) {
    const dir = instanceDir(ext);
    if (!dir) continue;
    for (const a of ext.agents) {
      if (!otherEnabledAgents.has(a)) continue;
      const set = otherAgentDirs.get(dir) ?? new Set<string>();
      set.add(a);
      otherAgentDirs.set(dir, set);
    }
  }

  const exclusive: Extension[] = [];
  const shared: Extension[] = [];
  const vendorBaseline: Extension[] = [];
  const sharedAgentsSet = new Set<string>();

  for (const ext of extensions) {
    if (!ext.agents.includes(agentName)) continue;

    if (isVendorBaseline(ext.pack, shippedPacks)) {
      vendorBaseline.push(ext);
      continue;
    }

    // CLI bundles span agents via a shared system binary — keep them out of
    // single-agent cleanup so disabling one agent never deletes a shared CLI.
    if (ext.kind === "cli") {
      const otherOwners = ext.agents.filter((a) => otherEnabledAgents.has(a));
      if (otherOwners.length > 0) {
        shared.push(ext);
        for (const o of otherOwners) sharedAgentsSet.add(o);
      } else {
        // Even a single-agent CLI binary may be used from the shell; treat as
        // shared/preserved unless explicitly uninstalled via Extensions.
        shared.push(ext);
      }
      continue;
    }

    // Multi-agent single row (if any other enabled agent is on the same row)
    const rowOtherAgents = ext.agents.filter((a) => otherEnabledAgents.has(a));
    const dir = ext.kind === "skill" ? instanceDir(ext) : null;
    const dirOtherAgents = dir ? otherAgentDirs.get(dir) : undefined;

    if (
      rowOtherAgents.length > 0 ||
      (dirOtherAgents && dirOtherAgents.size > 0)
    ) {
      shared.push(ext);
      for (const a of rowOtherAgents) sharedAgentsSet.add(a);
      if (dirOtherAgents) {
        for (const a of dirOtherAgents) sharedAgentsSet.add(a);
      }
      continue;
    }

    exclusive.push(ext);
  }

  return {
    exclusive,
    shared,
    sharedAgents: sortAgentNames([...sharedAgentsSet]),
    vendorBaseline,
  };
}
