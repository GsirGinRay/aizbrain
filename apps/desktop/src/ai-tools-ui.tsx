import { useCallback, useEffect, useRef, useState } from "react";
import { Plug } from "lucide-react";
import { describeError } from "./app-shared";
import { useNativeEvent } from "./inbox-relay-ui";
import type { AiToolId, AiToolStatus, AiToolsApi, AiToolsStatus } from "./ipc";

type Translate = (key: string, values?: Record<string, string | number>) => string;

const TOOL_NAMES: Record<AiToolId, string> = {
  claude: "Claude Code · Grok Build",
  codex: "Codex",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  gemini: "Gemini CLI",
};
/** Steps the user has to take once in the tool itself, or what is unusual about its file. */
const TOOL_HINTS: Partial<Record<AiToolId, string>> = {
  claude: "aiTools.hint.claude",
  codex: "aiTools.hint.codex",
};
const STATE_NOTES: Partial<Record<AiToolStatus["state"], string>> = {
  broken: "aiTools.state.broken",
  invalid: "aiTools.state.invalid",
};

/** One switch per AI tool. `vault` is the open folder; its hooks are what the switches show. */
export function AiToolsSettingsCard({ api, vault, t }: {
  api: AiToolsApi;
  vault: string | null;
  t: Translate;
}) {
  const [status, setStatus] = useState<AiToolsStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<AiToolId | null>(null);
  const [result, setResult] = useState<{ tool: AiToolId; changed?: string; error?: string } | null>(null);
  const request = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++request.current;
    if (!vault) {
      setStatus(null);
      return;
    }
    try {
      const next = await api.status();
      if (current !== request.current) return;
      setStatus(next);
      setFailed(false);
    } catch {
      // Outside the desktop app there is nothing to connect.
      if (current === request.current) setFailed(true);
    }
  }, [api, vault]);
  useEffect(() => {
    setStatus(null);
    setResult(null);
    void refresh();
    return () => { request.current += 1; };
  }, [refresh]);
  // Building the AI handoff files writes Markdown, which makes the switches usable.
  useNativeEvent("vault-changed", () => void refresh());

  const toggle = async (tool: AiToolId, enabled: boolean) => {
    setBusy(tool);
    setResult(null);
    try {
      const next = await api.set(tool, enabled);
      setResult({ tool, changed: next.path });
    } catch (cause) {
      setResult({ tool, error: describeError(cause, t("aiTools.failed")) });
    }
    await refresh();
    setBusy(null);
  };

  const message = !vault ? "aiTools.noVault" : failed ? "aiTools.unavailable" : !status ? "aiTools.loading" : !status.handoffReady ? "aiTools.notReady" : null;
  return (
    <section className="settings-card ai-tools-settings">
      <h2><Plug aria-hidden="true" />{t("aiTools.title")}</h2>
      <p>{t("aiTools.hint")}</p>
      {message && <p className="ai-tools-message" role="status">{t(message)}</p>}
      {!failed && status && (
        <ul className="ai-tools-list" aria-busy={busy !== null}>
          {status.tools.map((item) => {
            const hint = TOOL_HINTS[item.tool];
            const note = STATE_NOTES[item.state];
            const own = result?.tool === item.tool ? result : null;
            return (
              <li key={item.tool}>
                <label>
                  <span>{TOOL_NAMES[item.tool]}</span>
                  <input
                    type="checkbox"
                    role="switch"
                    checked={item.state === "connected"}
                    disabled={busy !== null || !status.handoffReady}
                    onChange={(event) => void toggle(item.tool, event.target.checked)}
                  />
                </label>
                {hint && <small>{t(hint)}</small>}
                {note && <small className="ai-tools-warning">{t(note)}</small>}
                {busy === item.tool && <small role="status">{t("aiTools.working")}</small>}
                {own?.error && <small className="ai-tools-warning" role="alert">{own.error}</small>}
                <small className="ai-tools-path" role={own?.changed ? "status" : undefined}>
                  {t(own?.changed ? "aiTools.changed" : "aiTools.file", { path: own?.changed ?? item.path })}
                </small>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
