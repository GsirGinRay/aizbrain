import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { installHook } from "./hook-config";
import { builtBundles, tempDir, writeFile } from "./test-support";

const INBOX = "Inbox/Inbox.md";
const TURN = { agent: "plan", model: { providerID: "p", modelID: "m", variant: "high" } };

/** A vault with the plugin installed, loaded the way OpenCode loads it. */
async function installed(hook: string): Promise<{ vault: string; plugin: any }> {
  const vault = tempDir();
  writeFile(vault, ".ai/INSTRUCTIONS.md", "# My own rules\n\n<!-- aizbrain:write-back v1 -->\n## Write back when you finish\n");
  writeFile(vault, INBOX, "- [ ] #task A\n");
  const file = installHook("opencode", vault, hook);
  return { vault, plugin: (await import(pathToFileURL(file).href)).default };
}

function edit(vault: string, content = "- [x] #task A\n"): void {
  const future = new Date(Date.now() + 2000);
  fs.utimesSync(writeFile(vault, INBOX, content), future, future);
}

describe("OpenCode plugin", () => {
  let hook: string;
  const saved = { HOME: process.env.HOME, LOCALAPPDATA: process.env.LOCALAPPDATA };
  before(async () => {
    ({ hook } = await builtBundles());
  });
  beforeEach(() => {
    const home = tempDir();
    process.env.HOME = home;
    process.env.LOCALAPPDATA = path.join(home, "AppData");
  });
  after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  /** OpenCode 1: hooks come back from `server()`. */
  async function v1() {
    const { vault, plugin } = await installed(hook);
    const prompts: any[] = [];
    const client = {
      session: {
        get: async ({ path: { id } }: any) => ({ data: { id, parentID: id === "child" ? "s" : undefined } }),
        promptAsync: async (input: any) => { prompts.push(input); },
      },
    };
    const hooks = await plugin.server({ client, directory: vault });
    const start = async (sessionID: string) => {
      await hooks["chat.message"]({ sessionID }, { message: TURN, parts: [] });
      const output = { system: ["base"] };
      await hooks["experimental.chat.system.transform"]({ sessionID, model: {} }, output);
      return output.system;
    };
    const event = (type: string, sessionID: string) => hooks.event({ event: { type, properties: { sessionID } } });
    return { vault, prompts, start, event };
  }

  /** OpenCode 2: hooks are registered on the context. */
  async function v2() {
    const { vault, plugin } = await installed(hook);
    const hooks: Record<string, (event: any) => Promise<void>> = {};
    const sent: any[] = [];
    let publish: (event: any) => void = () => undefined;
    const ctx = {
      location: { directory: vault },
      session: {
        get: async ({ sessionID }: any) => ({ id: sessionID, parentID: sessionID === "child" ? "s" : undefined }),
        synthetic: async (input: any) => { sent.push(input); },
        hook: async (name: string, callback: (event: any) => Promise<void>) => { hooks[name] = callback; },
      },
      event: {
        async *subscribe({ signal }: { signal: AbortSignal }) {
          while (!signal.aborted) yield await new Promise((resolve) => { publish = resolve; });
        },
      },
    };
    const cleanup = await plugin.setup(ctx);
    const start = async (sessionID: string) => {
      const event = { sessionID, system: [] as any[] };
      await hooks.context!(event);
      return event.system;
    };
    return { vault, hooks, sent, start, publish: (event: any) => publish(event), cleanup };
  }

  it("1.x: adds the context to every request and asks once for a work log, with the turn's agent and model", async () => {
    const { vault, prompts, start, event } = await v1();
    const system = await start("s");
    assert.equal(system.length, 2);
    assert.ok(system[1]!.includes(vault.replace(/\\/g, "/")));
    assert.deepEqual(await start("s"), system, "the same text each time keeps the prompt cache warm");
    await event("session.idle", "s");
    assert.equal(prompts.length, 0, "a question-only turn is not interrupted");
    await start("s");
    edit(vault);
    await Promise.all([event("session.idle", "s"), event("session.idle", "s")]);
    assert.equal(prompts.length, 1);
    assert.deepEqual(prompts[0].path, { id: "s" });
    assert.equal(prompts[0].body.agent, "plan");
    assert.deepEqual(prompts[0].body.model, { providerID: "p", modelID: "m" });
    assert.ok(prompts[0].body.parts[0].text.includes("AI work log"));
    await start("s");
    await event("session.idle", "s");
    assert.equal(prompts.length, 1, "only one reminder per session");
  });

  it("1.x: a failed or cancelled turn, a subagent and an unknown session are never held back", async () => {
    const { vault, prompts, start, event } = await v1();
    await start("s");
    await start("child");
    edit(vault);
    await event("session.idle", "child");
    await event("session.idle", "stranger");
    await event("session.error", "s");
    await event("session.idle", "s");
    assert.equal(prompts.length, 0);
    await start("s");
    await event("session.idle", "s");
    assert.equal(prompts.length, 1, "the next normal turn is checked again");
  });

  it("2.x: adds the context and keeps the turn going from the idle hook", async () => {
    const { vault, hooks, sent, start, publish, cleanup } = await v2();
    const system = await start("s");
    assert.equal(system[0].type, "text");
    assert.ok(system[0].text.includes(vault.replace(/\\/g, "/")));
    edit(vault);
    const idle = hooks["experimental.idle"]!;
    await idle({ sessionID: "s", background: [{ kind: "shell", sessionID: "s" }] });
    assert.equal(sent.length, 0, "its own background work will wake the session again");
    await start("child");
    await idle({ sessionID: "child", background: [] });
    assert.equal(sent.length, 0);
    await idle({ sessionID: "s", background: [] });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].sessionID, "s");
    assert.ok(sent[0].text.includes("AI work log"));
    publish({ type: "session.execution.succeeded", data: { sessionID: "s" } });
    cleanup();
  });

  it("2.x without the idle hook: reminds when a turn succeeds", async () => {
    const { vault, sent, start, publish, cleanup } = await v2();
    await start("s");
    edit(vault);
    publish({ type: "session.execution.succeeded", data: { sessionID: "s" } });
    for (let i = 0; i < 100 && sent.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(sent.length, 1);
    cleanup();
  });

  it("a new work log lets the turn end, and a missing helper changes nothing", async () => {
    const { vault, prompts, start, event } = await v1();
    await start("s");
    edit(vault, "- [x] #task A\n\n  ### AI work log 2026-10-25 10:42 (OpenCode)\n  - Next: x\n");
    await event("session.idle", "s");
    assert.equal(prompts.length, 0);
    fs.rmSync(path.join(vault, ".ai/bin/aizbrain-hook.mjs"));
    assert.deepEqual(await start("late"), ["base"]);
    await event("session.idle", "late");
    assert.equal(prompts.length, 0);
  });
});
