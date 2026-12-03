import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentInfo,
  Extension,
  GroupedExtension,
  UpdateStatus,
} from "@/lib/types";
import { useAgentStore } from "@/stores/agent-store";
import { FloatingSelectionBar } from "../floating-selection-bar";

function makeExt(id: string): Extension {
  return {
    id,
    kind: "skill",
    name: id,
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
    source_path: null,
    cli_parent_id: null,
    cli_meta: null,
    install_meta: null,
    scope: { type: "global" },
  };
}

function makeGroup(
  over: Partial<GroupedExtension> & { groupKey: string },
): GroupedExtension {
  return {
    scope: { type: "global" },
    name: over.groupKey,
    kind: "skill",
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
    instances: [makeExt(`inst-${over.groupKey}`)],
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
    path: "",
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

describe("FloatingSelectionBar", () => {
  beforeEach(() => {
    useAgentStore.setState({
      agents: [makeAgent("claude")],
      agentOrder: ["claude"],
    } as never);
  });

  it("hides Enable when all selected extensions are already enabled", () => {
    render(
      <FloatingSelectionBar
        selectedGroups={[
          makeGroup({ groupKey: "a", enabled: true }),
          makeGroup({ groupKey: "b", enabled: true }),
        ]}
        updateStatuses={new Map()}
        updating={false}
        hasDetailOpen={false}
        disableEscape={false}
        onEnable={vi.fn()}
        onDisable={vi.fn()}
        onManageAgents={vi.fn()}
        onUpdateSelected={vi.fn()}
        onDeleteSelected={vi.fn()}
        onClear={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: /Enable/i })).toBeNull();
    expect(
      screen.getByRole("button", { name: /Disable/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Manage Agents/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Delete/i })).toBeEnabled();
  });

  it("shows contextual counts for mixed enabled/disabled selection and Update when updatable", async () => {
    const onManageAgents = vi.fn();
    const onUpdateSelected = vi.fn();
    const onClear = vi.fn();

    const updateStatuses = new Map<string, UpdateStatus>([
      ["inst-a", { status: "update_available", remote_hash: "abc123" }],
      ["inst-b", { status: "update_available", remote_hash: "def456" }],
    ]);

    render(
      <FloatingSelectionBar
        selectedGroups={[
          makeGroup({ groupKey: "a", enabled: true }),
          makeGroup({ groupKey: "b", enabled: false }),
          makeGroup({ groupKey: "c", enabled: false }),
        ]}
        updateStatuses={updateStatuses}
        updating={false}
        hasDetailOpen={false}
        disableEscape={false}
        onEnable={vi.fn()}
        onDisable={vi.fn()}
        onManageAgents={onManageAgents}
        onUpdateSelected={onUpdateSelected}
        onDeleteSelected={vi.fn()}
        onClear={onClear}
      />,
    );

    expect(screen.getByText("Enable (2)")).toBeInTheDocument();
    expect(screen.getByText("Disable (1)")).toBeInTheDocument();
    expect(screen.getByText("Update (2)")).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: /Manage Agents/i }),
    );
    expect(onManageAgents).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByText("Update (2)"));
    expect(onUpdateSelected).toHaveBeenCalledTimes(1);

    await userEvent.keyboard("{Escape}");
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("disables Delete when all selected extensions are built-in vendor baselines", () => {
    useAgentStore.setState({
      agents: [
        makeAgent("claude", {
          capabilities: { vendor_baseline_packs: ["claude-shipped"] },
        }),
      ],
      agentOrder: ["claude"],
    } as never);

    render(
      <FloatingSelectionBar
        selectedGroups={[makeGroup({ groupKey: "a", pack: "claude-shipped" })]}
        updateStatuses={new Map()}
        updating={false}
        hasDetailOpen={false}
        disableEscape={false}
        onEnable={vi.fn()}
        onDisable={vi.fn()}
        onManageAgents={vi.fn()}
        onUpdateSelected={vi.fn()}
        onDeleteSelected={vi.fn()}
        onClear={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: /Delete/i })).toBeDisabled();
  });
});
