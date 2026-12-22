import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import { translate } from "./ui-preferences";
import type { AiToolId, AiToolStatus, AiToolsApi } from "./ipc";

const window = new Window({ url: "http://localhost/" });
const globals = globalThis as unknown as Record<string, unknown>;
globals.window = window;
globals.document = window.document;
Object.defineProperty(globalThis, "navigator", { value: window.navigator, configurable: true });
globals.localStorage = window.localStorage;
globals.HTMLElement = window.HTMLElement;
globals.Node = window.Node;
globals.Event = window.Event;
globals.KeyboardEvent = window.KeyboardEvent;
globals.MouseEvent = window.MouseEvent;

const { AiToolsSettingsCard } = await import("./ai-tools-ui");

const t = (key: string, values?: Record<string, string | number>) => translate("en", key, values);
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const FILES: Record<AiToolId, string> = {
  claude: "/vault/.claude/settings.json",
  codex: "/home/me/.codex/hooks.json",
  antigravity: "/vault/.agents/hooks.json",
  opencode: "/vault/.opencode/plugins/aizbrain.js",
  gemini: "/vault/.gemini/settings.json",
};

function fakeApi({ handoffReady = true, states = {}, fail }: {
  handoffReady?: boolean;
  states?: Partial<Record<AiToolId, AiToolStatus["state"]>>;
  fail?: string;
} = {}) {
  const calls: string[] = [];
  const current: Partial<Record<AiToolId, AiToolStatus["state"]>> = { claude: "not-connected", codex: "not-connected", antigravity: "not-connected", opencode: "not-connected", ...states };
  const item = (tool: AiToolId): AiToolStatus => ({ tool, state: current[tool]!, path: FILES[tool] });
  const api: AiToolsApi = {
    async status() { return { handoffReady, tools: (Object.keys(current) as AiToolId[]).map(item) }; },
    async set(tool, enabled) {
      calls.push(`${tool}:${enabled}`);
      // Tauri rejects with the plain string the command returned.
      if (fail) throw fail;
      current[tool] = enabled ? "connected" : "not-connected";
      return item(tool);
    },
  };
  return { api, calls };
}

async function mount(api: AiToolsApi, vault: string | null = "/vault") {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  flushSync(() => root.render(<AiToolsSettingsCard api={api} vault={vault} t={t} />));
  await settle();
  const row = (name: string) => [...container.querySelectorAll("li")].find((element) => element.textContent?.includes(name))!;
  const toggle = (name: string) => row(name).querySelector<HTMLInputElement>("input[role='switch']")!;
  return { container, row, toggle, cleanup: () => { root.unmount(); container.remove(); } };
}

test("each AI tool has a switch that connects it and shows the file it changed", async () => {
  const { api, calls } = fakeApi({ states: { claude: "connected" } });
  const view = await mount(api);
  try {
    assert.equal(view.container.querySelectorAll("input[role='switch']").length, 4);
    assert.equal(view.toggle("Claude Code").checked, true);
    assert.equal(view.toggle("OpenCode").checked, false);
    assert.ok(view.row("OpenCode").textContent!.includes(`File: ${FILES.opencode}`));

    flushSync(() => view.toggle("OpenCode").click());
    assert.equal(view.toggle("Codex").disabled, true, "one change at a time");
    await settle();
    assert.equal(view.toggle("OpenCode").checked, true);
    assert.ok(view.row("OpenCode").textContent!.includes(`Changed ${FILES.opencode}`));

    flushSync(() => view.toggle("Claude Code").click());
    await settle();
    assert.equal(view.toggle("Claude Code").checked, false);
    assert.deepEqual(calls, ["opencode:true", "claude:false"]);
  } finally {
    view.cleanup();
  }
});

test("a failed switch goes back and says why", async () => {
  const { api } = fakeApi({ fail: "/vault/.claude/settings.json is not valid JSON; left unchanged" });
  const view = await mount(api);
  try {
    flushSync(() => view.toggle("Claude Code").click());
    await settle();
    assert.equal(view.toggle("Claude Code").checked, false);
    assert.match(view.row("Claude Code").querySelector("[role='alert']")!.textContent!, /not valid JSON/);
    assert.equal(view.toggle("Claude Code").disabled, false);
  } finally {
    view.cleanup();
  }
});

test("a hook whose program is gone is off and explains the repair", async () => {
  const view = await mount(fakeApi({ states: { codex: "broken" } }).api);
  try {
    assert.equal(view.toggle("Codex").checked, false);
    assert.ok(view.row("Codex").textContent!.includes(t("aiTools.state.broken")));
  } finally {
    view.cleanup();
  }
});

test("without the AI handoff files the switches wait and say what to do", async () => {
  const view = await mount(fakeApi({ handoffReady: false }).api);
  try {
    assert.ok(view.container.textContent!.includes(t("aiTools.notReady")));
    assert.ok([...view.container.querySelectorAll<HTMLInputElement>("input")].every((input) => input.disabled));
  } finally {
    view.cleanup();
  }
});

test("outside the desktop app, or without a folder, the card only explains itself", async () => {
  const offline: AiToolsApi = {
    async status() { throw new Error("TAURI_INVOKE_STUBBED"); },
    async set() { throw new Error("TAURI_INVOKE_STUBBED"); },
  };
  for (const [vault, message] of [["/vault", "aiTools.unavailable"], [null, "aiTools.noVault"]] as const) {
    const view = await mount(offline, vault);
    try {
      assert.ok(view.container.textContent!.includes(t(message)));
      assert.equal(view.container.querySelector("input"), null);
    } finally {
      view.cleanup();
    }
  }
});
