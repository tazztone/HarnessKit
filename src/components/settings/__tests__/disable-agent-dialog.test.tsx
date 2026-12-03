import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentCleanupAnalysis } from "@/lib/agent-plan";
import type { Extension } from "@/lib/types";
import { useExtensionStore } from "@/stores/extension-store";
import { DisableAgentDialog } from "../disable-agent-dialog";

const deleteExtension = vi.fn();

vi.mock("@/lib/invoke", () => ({
  api: {
    deleteExtension: (...args: unknown[]) => deleteExtension(...args),
    uninstallCliBinary: vi.fn().mockResolvedValue(undefined),
  },
}));

function makeExt(over: Partial<Extension> & { id: string }): Extension {
  return {
    kind: "skill",
    name: "pi-skill",
    description: "",
    source: { origin: "local", url: null, version: null, commit_hash: null },
    agents: ["pi"],
    tags: [],
    pack: null,
    permissions: [],
    enabled: true,
    trust_score: null,
    installed_at: "2026-01-01",
    updated_at: "2026-01-01",
    source_path: "/home/u/.pi/agent/skills/pi-skill/SKILL.md",
    cli_parent_id: null,
    cli_meta: null,
    install_meta: null,
    scope: { type: "global" },
    ...over,
  };
}

describe("DisableAgentDialog", () => {
  beforeEach(() => {
    deleteExtension.mockReset().mockResolvedValue(undefined);
    useExtensionStore.setState({
      extensions: [makeExt({ id: "ex-1", name: "pi-only" })],
      rescanAndFetch: vi.fn().mockResolvedValue(undefined),
    } as never);
  });

  it("shows exclusive extensions, shared notice, and supports Disable & uninstall", async () => {
    const analysis: AgentCleanupAnalysis = {
      exclusive: [makeExt({ id: "ex-1", name: "pi-only" })],
      shared: [makeExt({ id: "sh-1", name: "shared-skill" })],
      sharedAgents: ["claude", "codex"],
      vendorBaseline: [],
    };
    const onDisableOnly = vi.fn().mockResolvedValue(undefined);
    const onDisableAfterCleanup = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(
      <DisableAgentDialog
        agentName="pi"
        analysis={analysis}
        onDisableOnly={onDisableOnly}
        onDisableAfterCleanup={onDisableAfterCleanup}
        onClose={onClose}
      />,
    );

    expect(screen.getByText("pi-only")).toBeInTheDocument();
    expect(
      screen.getByText(/shared with Claude Code, Codex/i),
    ).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: /Disable & uninstall \(1\)/i }),
    );

    expect(deleteExtension).toHaveBeenCalledWith("ex-1");
    expect(onDisableAfterCleanup).toHaveBeenCalledTimes(1);
    expect(onDisableOnly).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("supports Disable only without deleting files", async () => {
    const analysis: AgentCleanupAnalysis = {
      exclusive: [makeExt({ id: "ex-1", name: "pi-only" })],
      shared: [],
      sharedAgents: [],
      vendorBaseline: [],
    };
    const onDisableOnly = vi.fn().mockResolvedValue(undefined);
    const onDisableAfterCleanup = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(
      <DisableAgentDialog
        agentName="pi"
        analysis={analysis}
        onDisableOnly={onDisableOnly}
        onDisableAfterCleanup={onDisableAfterCleanup}
        onClose={onClose}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Disable only" }));

    expect(deleteExtension).not.toHaveBeenCalled();
    expect(onDisableOnly).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
