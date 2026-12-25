/**
 * Work the user hands to an AI: `#to-ai` on the task line.
 *
 * `aiLogs` in the task marker is how many AI work logs the task had when it was
 * handed over. One more log means the AI has reported back. Counting avoids
 * comparing clocks: an AI may write a wrong time, or a time without minutes.
 */
import type { BrainTaskSnapshot } from "./types";
import { parseAiWorklog, type AiWorklogEntry } from "./ai-worklog";
import type { VaultLocale } from "./vault-paths";

export type AiStage = "ai" | "review";

const SENT_BACK_HEADING = /^\s*#{2,4}\s*(?:退回|Sent back)\s+\d{4}-\d{2}-\d{2}/i;
const WORKLOG_HEADING = /^\s*#{2,4}\s*(?:AI 工作紀錄|AI work log)\s/i;
const ANY_HEADING = /^\s*#{1,6}\s/;

/**
 * Where a handed-over task is, or null when it is the user's own or accepted.
 * A ticked task still waits for review: the AI rules tell the AI to tick it.
 */
export function aiStage(task: BrainTaskSnapshot): AiStage | null {
  if (!task.toAi || task.aiOkAt) return null;
  if (task.status === "done") return "review";
  return parseAiWorklog(task.body).length > (task.aiLogs ?? 0) ? "review" : "ai";
}

export function latestAiWorklog(task: BrainTaskSnapshot): AiWorklogEntry | null {
  return parseAiWorklog(task.body).at(-1) ?? null;
}

/** What the user asked to change, when that came after the last work log. */
export function aiFeedback(task: BrainTaskSnapshot): string | null {
  let feedback: string[] | null = null;
  let reading = false;
  for (const line of (task.body ?? "").split(/\r?\n/)) {
    if (SENT_BACK_HEADING.test(line)) {
      feedback = [];
      reading = true;
    } else if (WORKLOG_HEADING.test(line)) {
      feedback = null;
      reading = false;
    } else if (ANY_HEADING.test(line)) {
      reading = false;
    } else if (reading && line.trim()) {
      feedback!.push(line.trim());
    }
  }
  return feedback?.length ? feedback.join(" ") : null;
}

/** Hands a task to an AI, or hands it over again. Logs written so far do not count as its answer. */
export function handToAi(task: BrainTaskSnapshot): BrainTaskSnapshot {
  return {
    ...task,
    status: task.status === "done" ? "todo" : task.status,
    completedAt: null,
    toAi: true,
    aiLogs: parseAiWorklog(task.body).length,
    ...(task.aiOkAt ? { aiOkAt: null } : {}),
  };
}

/** Back to the user's own list. Work logs stay in the note. */
export function takeBackFromAi(task: BrainTaskSnapshot): BrainTaskSnapshot {
  return { ...task, toAi: false, aiLogs: null, aiOkAt: null };
}

export function acceptAiWork(task: BrainTaskSnapshot, today: string): BrainTaskSnapshot {
  return { ...task, status: "done", completedAt: task.status === "done" ? task.completedAt ?? today : today, aiOkAt: today };
}

/** Writes what to change under the task and hands it over again. `stamp` is local `YYYY-MM-DD HH:MM`. */
export function sendBackToAi(task: BrainTaskSnapshot, feedback: string, stamp: string, locale: VaultLocale): BrainTaskSnapshot {
  const body = (task.body ?? "").trimEnd();
  // One plain line, so nothing typed here can end up as a heading or a task.
  const text = feedback.replace(/\s+/g, " ").trim().replace(/^(?=[#>+*-])/, "\\");
  const block = `### ${locale === "en" ? "Sent back" : "退回"} ${stamp}\n\n${text}`;
  return handToAi({ ...task, body: body ? `${body}\n\n${block}` : block });
}

/**
 * Ticking a handed-over task in the app is accepting it, whichever view it was
 * ticked in; reopening it withdraws that. `null` (an undo) is left alone.
 */
export function withAiAcceptance(before: readonly BrainTaskSnapshot[], after: readonly BrainTaskSnapshot[], today: string): BrainTaskSnapshot[] {
  if (!after.some((task) => task.toAi)) return [...after];
  const wasDone = new Map(before.flatMap((task) => task.id ? [[task.id, task.status === "done"] as const] : []));
  return after.map((task) => {
    if (!task.toAi || !task.id) return task;
    if (task.status === "done") {
      return wasDone.get(task.id) === false && task.aiOkAt === undefined ? { ...task, aiOkAt: today } : task;
    }
    return task.aiOkAt ? { ...task, aiOkAt: null } : task;
  });
}

/** Tasks an AI may pick up now: not dated in the future. */
export function tasksForAi(tasks: readonly BrainTaskSnapshot[], today: string): BrainTaskSnapshot[] {
  return tasks.filter((task) => (!task.taskDate || task.taskDate <= today) && aiStage(task) === "ai");
}

/** Everything the AI has reported back on, whatever its date. */
export function tasksToReview(tasks: readonly BrainTaskSnapshot[]): BrainTaskSnapshot[] {
  return tasks.filter((task) => aiStage(task) === "review");
}
