// aizbrain hook for OpenCode. Generated file, do not edit: installing the hook
// again replaces it and uninstalling removes it.
//
// OpenCode has plugins instead of hook commands, so this one runs the same
// `--aizbrain-hook` command as the other tools: "session-start" gives the AI
// today's context, "stop" asks once for a missing work log. It passes on the
// session id and folder, never the conversation, and fails open: when the
// command cannot run, the session carries on unchanged.
import { spawn } from "node:child_process";

const COMMAND = [];
const TIMEOUT_MS = 30_000;

function runHook(event, sessionID, directory) {
  return new Promise((resolve) => {
    const result = { code: 0, stdout: "", stderr: "" };
    try {
      const child = spawn(COMMAND[0], [...COMMAND.slice(1), event], {
        cwd: directory,
        stdio: ["pipe", "pipe", "pipe"],
        timeout: TIMEOUT_MS,
        windowsHide: true,
      });
      child.stdout.setEncoding("utf8").on("data", (text) => { result.stdout += text; });
      child.stderr.setEncoding("utf8").on("data", (text) => { result.stderr += text; });
      child.on("error", () => resolve(result));
      child.on("close", (code) => resolve({ ...result, code }));
      child.stdin.on("error", () => {});
      child.stdin.end(JSON.stringify({ session_id: sessionID, cwd: directory }));
    } catch {
      resolve(result);
    }
  });
}

/** What both OpenCode versions share. `parentOf` resolves to a subagent's parent session. */
function hookSessions(directory, parentOf) {
  const contexts = new Map();
  return {
    /** Runs session-start before the first request of a session, then repeats its answer. */
    context(sessionID) {
      if (!contexts.has(sessionID)) {
        contexts.set(sessionID, runHook("session-start", sessionID, directory).then(({ stdout }) => {
          try {
            return JSON.parse(stdout).hookSpecificOutput.additionalContext ?? "";
          } catch {
            return "";
          }
        }));
      }
      return contexts.get(sessionID);
    },
    /** The write-back reminder, or "" when the turn may end. A subagent's edits count for its parent. */
    async reminder(sessionID) {
      if (!contexts.has(sessionID)) return "";
      try {
        if (await parentOf(sessionID)) return "";
      } catch {
        return "";
      }
      const { code, stderr } = await runHook("stop", sessionID, directory);
      return code === 2 ? stderr.trim() : "";
    },
  };
}

export default {
  id: "aizbrain",

  /** OpenCode 2. */
  async setup(ctx) {
    const sessions = hookSessions(ctx.location.directory, async (sessionID) => (await ctx.session.get({ sessionID })).parentID);
    const remind = async (sessionID) => {
      const text = await sessions.reminder(sessionID);
      if (text) await ctx.session.synthetic({ sessionID, text, description: "aizbrain" }).catch(() => {});
    };
    await ctx.session.hook("context", async (event) => {
      const text = await sessions.context(event.sessionID);
      if (text) event.system.push({ type: "text", text });
    });
    // Runs just before a session goes idle and keeps the same turn going.
    let hasIdleHook = false;
    await ctx.session.hook("experimental.idle", async (event) => {
      hasIdleHook = true;
      // The session's own background work wakes it again, and then this runs again.
      if (!event.background?.some((work) => work.sessionID === event.sessionID)) await remind(event.sessionID);
    });
    // Before 2.3 there may be no idle hook; the end of a successful turn is the next best thing.
    const controller = new AbortController();
    void (async () => {
      for await (const event of ctx.event.subscribe({ types: ["session.execution.succeeded"], signal: controller.signal })) {
        if (event.type === "session.execution.succeeded" && !hasIdleHook) await remind(event.data.sessionID);
      }
    })().catch(() => {});
    return () => controller.abort();
  },

  /** OpenCode 1.18.29 and later. */
  async server({ client, directory }) {
    const sessions = hookSessions(directory, async (sessionID) => (await client.session.get({ path: { id: sessionID } })).data.parentID);
    const turns = new Map();
    return {
      "chat.message": async ({ sessionID }, { message }) => {
        turns.set(sessionID, { agent: message.agent, model: message.model });
      },
      "experimental.chat.system.transform": async ({ sessionID }, { system }) => {
        const text = sessionID ? await sessions.context(sessionID) : "";
        if (text) system.push(text);
      },
      event: async ({ event }) => {
        const sessionID = event.properties?.sessionID;
        const turn = turns.get(sessionID);
        if (!turn || (event.type !== "session.idle" && event.type !== "session.error")) return;
        // A turn is over once. After an error or a cancel, the idle that follows finds none.
        turns.delete(sessionID);
        const text = event.type === "session.idle" ? await sessions.reminder(sessionID) : "";
        if (!text) return;
        const { agent, model } = turn;
        await client.session.promptAsync({
          path: { id: sessionID },
          body: { agent, model: model && { providerID: model.providerID, modelID: model.modelID }, parts: [{ type: "text", text }] },
        }).catch(() => {});
      },
    };
  },
};
