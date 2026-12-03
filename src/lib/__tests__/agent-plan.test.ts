import { describe, expect, it } from "vitest";
import {
  analyzeAgentCleanup,
  buildBulkDeletePlan,
  buildRemovalPlan,
  collectShippedPacks,
  computeAgentCoverage,
} from "@/lib/agent-plan";
import type { AgentInfo, Extension, GroupedExtension } from "@/lib/types";

function makeExt(over: Partial<Extension> & { id: string }): Extension {
  return {
    kind: "skill",
    name: "pdf",
    description: "",
    source: { origin: "local", url: null, version: null, commit_hash: null },
    agents: ["claude"],
    tags: [],
    pack: null,
    permissions: [],
    enabled: true,
    trust_score: null,
    installed_at: "2026-01-01",
    updated_at: "2026-01-01",
    source_path: "/home/u/.claude/skills/pdf/SKILL.md",
    cli_parent_id: null,
    cli_meta: null,
    install_meta: null,
    scope: { type: "global" },
    ...over,
  };
}

function makeAgent(
  name: string,
  over: Omit<Partial<AgentInfo>, "capabilities"> & {
    capabilities?: Partial<AgentInfo["capabilities"]>;
  } = {},
): AgentInfo {
  const { capabilities, ...rest } = over;
  return {
    name,
    detected: true,
    extension_count: 0,
    path: `/home/u/.${name}`,
    enabled: true,
    capabilities: {
      project_install: { skill: true, mcp: true, hook: true, cli: true },
      hooks_supported: true,
      global_hook_install: true,
      ...capabilities,
    },
    ...rest,
  };
}

function makeGroup(
  instances: Extension[],
  over: Partial<GroupedExtension> = {},
): GroupedExtension {
  const first = instances[0];
  return {
    groupKey: `${first.kind}:${first.name}`,
    scope: first.scope,
    name: first.name,
    kind: first.kind,
    description: first.description,
    source: first.source,
    agents: [...new Set(instances.flatMap((i) => i.agents))],
    tags: [],
    pack: first.pack,
    permissions: [],
    enabled: first.enabled,
    trust_score: null,
    installed_at: first.installed_at,
    updated_at: first.updated_at,
    instances,
    ...over,
  };
}

describe("agent-plan", () => {
  it("computes coverage counts and detects shared directories per agent", () => {
    const claude = makeAgent("claude");
    const pi = makeAgent("pi");
    const codex = makeAgent("codex");

    const sharedPath = "/home/u/.agents/skills/code-review/SKILL.md";
    const extPi = makeExt({
      id: "cr-pi",
      name: "code-review",
      agents: ["pi"],
      source_path: sharedPath,
    });
    const extCodex = makeExt({
      id: "cr-codex",
      name: "code-review",
      agents: ["codex"],
      source_path: sharedPath,
    });
    const extClaudeOnly = makeExt({
      id: "tdd-claude",
      name: "tdd",
      agents: ["claude"],
      source_path: "/home/u/.claude/skills/tdd/SKILL.md",
    });

    const g1 = makeGroup([extPi, extCodex]);
    const g2 = makeGroup([extClaudeOnly]);
    const all = [extPi, extCodex, extClaudeOnly];

    const cov = computeAgentCoverage(
      [g1, g2],
      [claude, pi, codex],
      all,
      { type: "global" },
      new Set(),
    );

    expect(cov.get("claude")).toMatchObject({
      installedCount: 1,
      totalCount: 2,
      removableCount: 1,
      installableCount: 1,
      sharedWithAgents: [],
    });
    expect(cov.get("pi")).toMatchObject({
      installedCount: 1,
      totalCount: 2,
      removableCount: 1,
      installableCount: 1,
      sharedWithAgents: ["codex"],
    });
    expect(cov.get("codex")?.sharedWithAgents).toEqual(["pi"]);
  });

  it("deduplicates shared physical dirs and warns about unselected sharing agents", () => {
    const pi = makeAgent("pi");
    const codex = makeAgent("codex");
    const sharedPath = "/home/u/.agents/skills/pr/SKILL.md";

    const ePi = makeExt({
      id: "pr-pi",
      name: "pr",
      agents: ["pi"],
      source_path: sharedPath,
    });
    const eCodex = makeExt({
      id: "pr-codex",
      name: "pr",
      agents: ["codex"],
      source_path: sharedPath,
    });
    const eGemini = makeExt({
      id: "pr-gemini",
      name: "pr",
      agents: ["gemini"],
      source_path: sharedPath,
    });

    const group = makeGroup([ePi, eCodex, eGemini]);
    const enabled = new Set(["pi", "codex", "gemini"]);

    // Removing Pi and Codex together issues one physical delete and warns about Gemini
    const plan = buildRemovalPlan(
      [group],
      [pi, codex],
      [ePi, eCodex, eGemini],
      { type: "global" },
      new Set(),
      enabled,
    );

    expect(plan.items).toHaveLength(1);
    expect(plan.items[0].targetAgents).toEqual(["pi", "codex"]);
    expect(plan.items[0].sharedWithUnselected).toEqual(["gemini"]);
    expect(plan.sharedWarnings).toHaveLength(1);
    expect(plan.sharedWarnings[0].affectedAgents).toEqual(["gemini"]);
  });

  it("skips vendor-baseline and CLI extensions in partial agent removal", () => {
    const claude = makeAgent("claude", {
      capabilities: {
        vendor_baseline_packs: ["claude-builtin"],
      },
    });
    const shipped = collectShippedPacks([claude]);

    const builtinExt = makeExt({
      id: "builtin-1",
      name: "core",
      pack: "claude-builtin",
      agents: ["claude"],
    });
    const cliExt = makeExt({
      id: "cli-1",
      kind: "cli",
      name: "gh-cli",
      agents: ["claude"],
    });

    const plan = buildRemovalPlan(
      [makeGroup([builtinExt]), makeGroup([cliExt])],
      [claude],
      [builtinExt, cliExt],
      { type: "global" },
      shipped,
      new Set(["claude"]),
    );

    expect(plan.items).toHaveLength(0);
    expect(plan.skipped).toEqual([
      {
        groupKey: "skill:core",
        targetAgent: "claude",
        reason: "vendor-baseline",
      },
      {
        groupKey: "cli:gh-cli",
        targetAgent: "claude",
        reason: "cli-partial-unsupported",
      },
    ]);
  });

  it("buildBulkDeletePlan skips vendor baseline and includes CLI children + binary paths", () => {
    const builtin = makeExt({
      id: "b-1",
      name: "builtin",
      pack: "shipped",
      agents: ["claude"],
    });
    const cliParent = makeExt({
      id: "cli-parent",
      kind: "cli",
      name: "mycli",
      pack: "mycli",
      agents: ["claude"],
      cli_meta: {
        binary_name: "mycli",
        binary_path: "/usr/local/bin/mycli",
        version: "1.0.0",
        install_method: "brew",
        credentials_path: null,
        api_domains: [],
      },
    });
    const cliChild = makeExt({
      id: "cli-child",
      kind: "skill",
      name: "mycli-skill",
      pack: "mycli",
      cli_parent_id: "cli-parent",
      agents: ["claude"],
    });

    const plan = buildBulkDeletePlan(
      [makeGroup([builtin]), makeGroup([cliParent])],
      [builtin, cliParent, cliChild],
      new Set(["shipped"]),
    );

    expect(plan.skippedVendorBaseline).toHaveLength(1);
    expect(plan.items).toHaveLength(1);
    expect(plan.items[0].instanceIds.sort()).toEqual([
      "cli-child",
      "cli-parent",
    ]);
    expect(plan.items[0].cliBinaryPaths).toEqual(["/usr/local/bin/mycli"]);
    expect(plan.items[0].childCount).toBe(1);
    expect(plan.totalCopies).toBe(2);
  });

  it("analyzeAgentCleanup separates agent-exclusive, shared-dir, and vendor-baseline extensions", () => {
    const pi = makeAgent("pi", {
      capabilities: { vendor_baseline_packs: ["pi-shipped"] },
    });
    const claude = makeAgent("claude");
    const disabledCursor = makeAgent("cursor", { enabled: false });

    const piExclusive = makeExt({
      id: "ex-1",
      name: "pi-only",
      agents: ["pi"],
      source_path: "/home/u/.pi/agent/skills/pi-only/SKILL.md",
    });
    const piSharedWithClaude = makeExt({
      id: "sh-1",
      name: "shared-skill",
      agents: ["pi"],
      source_path: "/home/u/.agents/skills/shared-skill/SKILL.md",
    });
    const claudeSameDir = makeExt({
      id: "sh-2",
      name: "shared-skill",
      agents: ["claude"],
      source_path: "/home/u/.agents/skills/shared-skill/SKILL.md",
    });
    const piSharedOnlyWithDisabledCursor = makeExt({
      id: "ex-2",
      name: "legacy-skill",
      agents: ["pi"],
      source_path: "/home/u/.agents/skills/legacy-skill/SKILL.md",
    });
    const cursorSameDir = makeExt({
      id: "cur-1",
      name: "legacy-skill",
      agents: ["cursor"],
      source_path: "/home/u/.agents/skills/legacy-skill/SKILL.md",
    });
    const piBuiltin = makeExt({
      id: "vb-1",
      name: "pi-core",
      pack: "pi-shipped",
      agents: ["pi"],
      source_path: "/home/u/.pi/agent/skills/pi-core/SKILL.md",
    });

    const result = analyzeAgentCleanup(
      "pi",
      [
        piExclusive,
        piSharedWithClaude,
        claudeSameDir,
        piSharedOnlyWithDisabledCursor,
        cursorSameDir,
        piBuiltin,
      ],
      [pi, claude, disabledCursor],
    );

    expect(result.exclusive.map((e) => e.id)).toEqual(["ex-1", "ex-2"]);
    expect(result.shared.map((e) => e.id)).toEqual(["sh-1"]);
    expect(result.sharedAgents).toEqual(["claude"]);
    expect(result.vendorBaseline.map((e) => e.id)).toEqual(["vb-1"]);
  });
});
