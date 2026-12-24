import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Translate } from "./app-shared";
import type { AiHandoffPlan } from "./architecture";

/** Tools that find the handoff by themselves, with the root file each one reads. */
const CONNECTABLE_TOOLS: ReadonlyArray<readonly [name: string, file: string]> = [
  ["Claude Code", "CLAUDE.md"],
  ["Codex", "AGENTS.md"],
  ["Antigravity", "AGENTS.md"],
  ["Grok Build", "AGENTS.md"],
  ["OpenCode", "AGENTS.md"],
  ["Cursor", "AGENTS.md"],
  ["VS Code", "AGENTS.md"],
  ["Qwen Code", "QWEN.md"],
];

export type AiHandoffStage = "offer" | "done";

function CopyLine({ text, t }: { text: string; t: Translate }) {
  const [result, setResult] = useState<"copied" | "failed" | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setResult("copied");
    } catch {
      setResult("failed");
    }
  };
  return (
    <div className="ai-handoff-copy">
      <code>{text}</code>
      <button type="button" className="secondary-button" aria-label={t("aiHandoff.copyLabel", { text })} onClick={() => void copy()}>
        {result === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        {t(result === "copied" ? "aiHandoff.copied" : "aiHandoff.copy")}
      </button>
      {result === "failed" && <small role="alert">{t("aiHandoff.copyFailed")}</small>}
    </div>
  );
}

/** Optional last step of the first run: create the AI handoff files, then try them. */
export function AiHandoffStep({ plan, stage, folder, hasTaskToday, busy, error, onCreate, onClose, t }: {
  plan: AiHandoffPlan;
  stage: AiHandoffStage;
  folder: string | null;
  hasTaskToday: boolean;
  busy: boolean;
  error: string;
  onCreate: () => void;
  onClose: () => void;
  t: Translate;
}) {
  const primaryRef = useRef<HTMLButtonElement>(null);
  useEffect(() => primaryRef.current?.focus(), [stage]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const offer = stage === "offer";
  const title = t(offer ? "aiHandoff.title" : plan.unlinkedEntryFiles.length ? "aiHandoff.almostTitle" : "aiHandoff.doneTitle");
  return (
    <div className="modal-backdrop">
      <section className="modal ai-handoff-modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-header"><div><span className="eyebrow">{t(offer ? "aiHandoff.eyebrow" : "aiHandoff.name")}</span><h2>{title}</h2></div></div>
        {error && <p className="ai-handoff-error" role="alert">{error}</p>}
        {offer ? (
          <>
            <p>{t("aiHandoff.body")}</p>
            <h3>{t("aiHandoff.tools")}</h3>
            <ul className="ai-handoff-tools">
              {CONNECTABLE_TOOLS.map(([name, file]) => <li key={name}><strong>{name}</strong> <code>{file}</code></li>)}
            </ul>
            <h3>{t("aiHandoff.files")}</h3>
            <ul className="review-list">
              {plan.changes.map((change) => (
                <li key={change.relativePath}>
                  <code>{change.relativePath}</code>
                  {change.operation === "write" && <> {t("aiHandoff.append")}</>}
                </li>
              ))}
            </ul>
            {plan.unlinkedEntryFiles.length > 0 && (
              <p>{t("aiHandoff.keeps", { files: plan.unlinkedEntryFiles.join(t("aiHandoff.separator")) })}</p>
            )}
          </>
        ) : (
          <>
            {plan.unlinkedEntryFiles.length > 0 && (
              <>
                <p>{t("aiHandoff.addLine", { files: plan.unlinkedEntryFiles.join(t("aiHandoff.separator")) })}</p>
                <CopyLine text={t("aiHandoff.line")} t={t} />
              </>
            )}
            <h3>{t("aiHandoff.try")}</h3>
            {!hasTaskToday && <p>{t("aiHandoff.needTask")}</p>}
            <ol className="ai-handoff-try">
              <li>
                {t("aiHandoff.tryOpen")}
                {folder && <code className="ai-handoff-folder">{folder}</code>}
              </li>
              <li>{t("aiHandoff.tryFirst")}<CopyLine text={t("aiHandoff.question1")} t={t} /></li>
              <li>{t("aiHandoff.trySecond")}<CopyLine text={t("aiHandoff.question2")} t={t} /></li>
            </ol>
          </>
        )}
        <div className="modal-actions">
          {offer ? (
            <>
              <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>{t("aiHandoff.skip")}</button>
              <span>{t("aiHandoff.later")}</span>
              <button ref={primaryRef} type="button" className="primary" disabled={busy} onClick={onCreate}>{t("aiHandoff.create")}</button>
            </>
          ) : (
            <>
              <span />
              <button ref={primaryRef} type="button" className="primary" onClick={onClose}>{t("aiHandoff.finish")}</button>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
