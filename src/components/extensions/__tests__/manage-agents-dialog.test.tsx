import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentInfo, Extension, GroupedExtension } from "@/lib/types";
import { useAgentStore } from "@/stores/agent-store";
import { useExtensionStore } from "@/stores/extension-store";
import { useScopeStore } from "@/stores/scope-store";
import { ManageAgentsDialog } from "../manage-agents-dialog";

const installToAgent = vi.fn();
const deleteExtension = vi.fn();

vi.mock("@/lib/invoke", () => ({
  api: {
    installToAgent: (...args: unknown[]) => installToAgent(...args),
    deleteExtension: (...args: unknown[]) => deleteExtension(...args),
    uninstallCliBinary: vi.fn().mockResolvedValue(undefined),
    listHermesCategories: vi.fn().mockResolvedValue([]),
  },
}));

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

function makeAgent(name: string): AgentInfo {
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
    },
  };
}

function makeGroup(instances: Extension[]): GroupedExtension {
  const first = instances[0];
  return {
    groupKey: `${first.kind}:${first.name}`,
    scope: first.scope,
    name: first.name,
    kind: first.kind,
    description: "",
    source: first.source,
    agents: [...new Set(instances.flatMap((i) => i.agents))],
    tags: [],
    pack: null,
    permissions: [],
    enabled: true,
    trust_score: null,
    installed_at: "2026-01-01",
    updated_at: "2026-01-01",
    instances,
  };
}

describe("ManageAgentsDialog", () => {
  beforeEach(() => {
    installToAgent
      .mockReset()
      .mockResolvedValue({ name: "pdf", matcher_copied_as_written: null });
    deleteExtension.mockReset().mockResolvedValue(undefined);
    useScopeStore.setState({ current: { type: "global" }, hydrated: true });
    useAgentStore.setState({
      agents: [makeAgent("claude"), makeAgent("pi"), makeAgent("codex")],
      agentOrder: ["claude", "pi", "codex"],
    } as never);
  });

  it("stages install to an uninstalled agent and removal from an installed agent in one apply", async () => {
    const onClaude = makeExt({
      id: "pdf-claude",
      agents: ["claude"],
      source_path: "/home/u/.claude/skills/pdf/SKILL.md",
    });
    const onPi = makeExt({
      id: "pdf-pi",
      agents: ["pi"],
      source_path: "/home/u/.pi/agent/skills/pdf/SKILL.md",
    });

    const rescan = vi.fn().mockResolvedValue(undefined);
    useExtensionStore.setState({
      extensions: [onClaude, onPi],
      rescanAndFetch: rescan,
    } as never);

    const onDone = vi.fn();
    render(
      <ManageAgentsDialog
        groups={[makeGroup([onClaude, onPi])]}
        activeAgentFilter="pi"
        onClose={vi.fn()}
        onDone={onDone}
      />,
    );

    // Quick-remove button appears for active agent filter "Pi"
    const quickRemoveBtn = screen.getByRole("button", {
      name: "Remove from Pi",
    });
    await userEvent.click(quickRemoveBtn);

    // Stage install to Codex as well
    await userEvent.click(screen.getByRole("button", { name: /Codex/i }));

    // Commit button reflects both (+1 install, -1 remove)
    const applyBtn = screen.getByRole("button", { name: "Apply (+1, −1)" });
    await userEvent.click(applyBtn);

    expect(installToAgent).toHaveBeenCalledTimes(1);
    expect(deleteExtension).toHaveBeenCalledWith("pdf-pi");
    expect(await screen.findByText("1 installed")).toBeInTheDocument();
    expect(screen.getByText(/1 removed/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("shows shared-directory warning when removing a skill stored in ~/.agents/skills", async () => {
    const sharedPath = "/home/u/.agents/skills/pdf/SKILL.md";
    const onPi = makeExt({
      id: "pdf-pi",
      agents: ["pi"],
      source_path: sharedPath,
    });
    const onCodex = makeExt({
      id: "pdf-codex",
      agents: ["codex"],
      source_path: sharedPath,
    });

    useExtensionStore.setState({
      extensions: [onPi, onCodex],
      rescanAndFetch: vi.fn().mockResolvedValue(undefined),
    } as never);

    render(
      <ManageAgentsDialog
        groups={[makeGroup([onPi, onCodex])]}
        activeAgentFilter="pi"
        onClose={vi.fn()}
        onDone={vi.fn()}
      />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Remove from Pi" }),
    );

    expect(
      screen.getByText(/shares a directory with Codex/i),
    ).toBeInTheDocument();
  });
});
