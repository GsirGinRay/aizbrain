import { useState, type DragEvent, type ReactNode } from "react";
import { Bot, Check, Copy, Target, Undo2, X } from "lucide-react";
import { aiFeedback, latestAiWorklog, type BrainTaskSnapshot } from "@second-brain/brain-core";

export const TODAY_SPLIT_KEY = "second-brain.todaySplit";
export type SplitPreference = "open" | "hidden" | null;

/** The timeline below lists everything; this column is for deciding, so it stays short. */
const MINE_SHOWN = 5;

type Translate = (key: string, values?: Record<string, string | number>) => string;
type Column = "mine" | "ai" | "review";
const COLUMNS: readonly Column[] = ["mine", "ai", "review"];

export function loadSplitPreference(storage: Pick<Storage, "getItem">): SplitPreference {
  try {
    const value = storage.getItem(TODAY_SPLIT_KEY);
    return value === "open" || value === "hidden" ? value : null;
  } catch {
    return null;
  }
}

/** What to paste into an AI tool that does not get the task list by itself. */
export function aiPrompt(task: BrainTaskSnapshot, t: Translate): string {
  const feedback = aiFeedback(task);
  return [
    t("split.prompt.task", { title: task.title }),
    ...(task.sourcePath ? [t("split.prompt.file", { path: task.sourcePath })] : []),
    ...(feedback ? [t("split.prompt.feedback", { feedback })] : []),
    t("split.prompt.finish"),
  ].join("\n");
}

export function SplitHint({ t, onOpen, onDismiss }: { t: Translate; onOpen: () => void; onDismiss: () => void }) {
  return (
    <div className="split-hint">
      <Bot aria-hidden="true" />
      <span>{t("split.hint")}</span>
      <button type="button" className="secondary-button" onClick={onOpen}>{t("split.hintOpen")}</button>
      <button type="button" className="split-hint-close" aria-label={t("notice.dismiss")} title={t("notice.dismiss")} onClick={onDismiss}><X aria-hidden="true" /></button>
    </div>
  );
}

function CopyPrompt({ task, t }: { task: BrainTaskSnapshot; t: Translate }) {
  const [result, setResult] = useState<"copied" | "failed" | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(aiPrompt(task, t));
      setResult("copied");
    } catch {
      setResult("failed");
    }
  };
  return (
    <button type="button" className="secondary-button" onClick={() => void copy()}>
      {result === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      <span aria-live="polite">{t(result === "copied" ? "split.copied" : result === "failed" ? "split.copyFailed" : "split.copy")}</span>
    </button>
  );
}

export function TodaySplit({ mine, forAi, review, t, onOpenTask, onFocus, onHand, onTakeBack, onAccept, onSendBack, onHide }: {
  mine: readonly BrainTaskSnapshot[];
  forAi: readonly BrainTaskSnapshot[];
  review: readonly BrainTaskSnapshot[];
  t: Translate;
  onOpenTask: (taskId: string) => void;
  onFocus: () => void;
  onHand: (task: BrainTaskSnapshot) => void;
  onTakeBack: (task: BrainTaskSnapshot) => void;
  onAccept: (task: BrainTaskSnapshot) => void;
  onSendBack: (task: BrainTaskSnapshot, feedback: string) => void;
  /** Offered while nothing is handed over. */
  onHide?: () => void;
}) {
  const [tab, setTab] = useState<Column>(review.length ? "review" : "mine");
  const [dragged, setDragged] = useState<{ id: string; from: Column } | null>(null);
  const [over, setOver] = useState<Column | null>(null);
  const [replying, setReplying] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const items: Record<Column, readonly BrainTaskSnapshot[]> = { mine, ai: forAi, review };

  const canDrop = (to: Column) => dragged !== null && to !== dragged.from && to !== "review";
  const acceptDrag = (event: DragEvent, to: Column) => {
    if (!canDrop(to)) return;
    event.preventDefault();
    setOver(to);
  };
  const drop = (to: Column) => {
    const task = dragged && items[dragged.from].find((item) => item.id === dragged.id);
    const allowed = canDrop(to);
    setDragged(null);
    setOver(null);
    if (!task || !allowed) return;
    if (to === "mine") onTakeBack(task);
    // Sending finished work back needs a word on what to change.
    else if (dragged.from === "review") startReply(task.id!);
    else onHand(task);
  };
  const startReply = (id: string) => {
    setReplying(id);
    setTab("review");
  };

  const actions: Record<Column, (task: BrainTaskSnapshot) => ReactNode> = {
    mine: (task) => (
      <button type="button" className="secondary-button" onClick={() => onHand(task)}><Bot aria-hidden="true" />{t("split.hand")}</button>
    ),
    ai: (task) => (
      <>
        <CopyPrompt task={task} t={t} />
        <button type="button" className="text-button" onClick={() => onTakeBack(task)}>{t("split.takeBack")}</button>
      </>
    ),
    review: (task) => replying === task.id ? (
      <form
        className="split-reply"
        onSubmit={(event) => {
          event.preventDefault();
          const field = event.currentTarget.elements.namedItem("feedback") as HTMLTextAreaElement;
          const feedback = field.value.trim();
          if (!feedback) { field.focus(); return; }
          onSendBack(task, feedback);
          setReplying(null);
        }}
        onKeyDown={(event) => { if (event.key === "Escape") setReplying(null); }}
      >
        <textarea name="feedback" autoFocus required rows={2} maxLength={1000} aria-label={t("split.feedback")} placeholder={t("split.feedback")} />
        <button type="submit" className="primary">{t("split.sendBack")}</button>
        <button type="button" className="text-button" onClick={() => setReplying(null)}>{t("split.cancel")}</button>
      </form>
    ) : (
      <>
        <button type="button" className="primary" onClick={() => onAccept(task)}><Check aria-hidden="true" />{t("split.accept")}</button>
        <button type="button" className="secondary-button" onClick={() => startReply(task.id!)}><Undo2 aria-hidden="true" />{t("split.sendBack")}</button>
      </>
    ),
  };

  const detail = (column: Column, task: BrainTaskSnapshot): ReactNode => {
    if (column === "mine") return null;
    if (column === "ai") {
      const asked = aiFeedback(task);
      return asked && <p className="split-note"><b>{t("split.asked")}</b>{asked}</p>;
    }
    const log = latestAiWorklog(task);
    if (!log) return <p className="split-note">{t("split.noLog")}</p>;
    return (
      <>
        {log.result && <p className="split-note"><b>{t("split.result")}</b>{log.result}</p>}
        {log.next && <p className="split-note"><b>{t("split.next")}</b>{log.next}</p>}
        <small>{[log.tool, `${log.date} ${log.time}`.trim()].join(" · ")}</small>
      </>
    );
  };

  return (
    <section className="today-panel today-split" aria-label={t("split.title")}>
      <header>
        <h3>{t("split.title")}</h3>
        {onHide && <button type="button" className="text-button" onClick={onHide}>{t("split.hide")}</button>}
      </header>
      <div className="split-tabs">
        {COLUMNS.map((column) => (
          <button key={column} type="button" aria-pressed={tab === column} onClick={() => setTab(column)}>{t(`split.${column}`)} {items[column].length}</button>
        ))}
      </div>
      <div className="split-columns">
        {COLUMNS.map((column) => {
          const shown = column === "mine" && !showAll ? items[column].slice(0, MINE_SHOWN) : items[column];
          const hidden = items[column].length - shown.length;
          return (
            <div
              key={column}
              className={`split-column is-${column}${tab === column ? " is-active" : ""}${over === column ? " is-over" : ""}`}
              // Entering counts too, or letting go right after crossing an edge is refused.
              onDragEnter={(event: DragEvent) => acceptDrag(event, column)}
              onDragOver={(event: DragEvent) => acceptDrag(event, column)}
              onDragLeave={(event: DragEvent) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver((current) => current === column ? null : current);
              }}
              onDrop={(event: DragEvent) => { event.preventDefault(); drop(column); }}
            >
              <h4>{t(`split.${column}`)}<span>{items[column].length}</span>
                {column === "mine" && mine.length > 0 && <button type="button" className="text-button" onClick={onFocus}><Target aria-hidden="true" />{t("today.focus.open")}</button>}
              </h4>
              {items[column].length === 0 && <p className="split-empty">{t(`split.${column}Empty`)}</p>}
              <ul>
                {shown.map((task) => (
                  <li
                    key={task.id}
                    draggable={replying !== task.id}
                    onDragStart={(event: DragEvent) => {
                      event.dataTransfer?.setData("text/plain", task.title);
                      setDragged({ id: task.id!, from: column });
                    }}
                    onDragEnd={() => { setDragged(null); setOver(null); }}
                  >
                    <button type="button" className="split-title" onClick={() => onOpenTask(task.id!)}>{task.title}{task.projectName && <small>{task.projectName}</small>}</button>
                    {detail(column, task)}
                    <div className="split-actions">{actions[column](task)}</div>
                  </li>
                ))}
              </ul>
              {hidden > 0 && <button type="button" className="text-button" onClick={() => setShowAll(true)}>{t("split.more", { count: hidden })}</button>}
            </div>
          );
        })}
      </div>
    </section>
  );
}
