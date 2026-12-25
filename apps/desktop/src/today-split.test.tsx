import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { mock } from "node:test";
import React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import type { BrainTaskSnapshot } from "@second-brain/brain-core";
import { translate, UI_PREFERENCES_KEY } from "./ui-preferences";
import { vaultAdapter } from "./test-vault";

register("./asset-loader.mjs", import.meta.url);

const window = new Window({ url: "http://localhost/" });
const globals = globalThis as unknown as Record<string, unknown>;
globals.window = window;
globals.document = window.document;
Object.defineProperty(globalThis, "navigator", { value: window.navigator, configurable: true });
for (const name of ["localStorage", "HTMLElement", "Node", "Event", "KeyboardEvent", "MouseEvent", "PointerEvent", "DragEvent", "CustomEvent", "IntersectionObserver"] as const) {
  globals[name] = window[name];
}
globals.getComputedStyle = window.getComputedStyle.bind(window);

const { App } = await import("./App");
const { localDateKey } = await import("./app-shared");
const { FocusMode, WrapUpDialog } = await import("./today-tools");
const { aiPrompt } = await import("./today-split");
const { loadFocusMinutes, addFocusMinutes, wrapUpSummary, focusQueue } = await import("./today-planning");

const t = (key: string, values?: Record<string, string | number>) => translate("zh-TW", key, values);
const NOTE = "收件匣/待辦.md";
const task = (id: string, patch: Partial<BrainTaskSnapshot> = {}): BrainTaskSnapshot => ({
  id, title: `任務${id}`, status: "todo", taskDate: "2026-12-25", priority: "normal", projectId: null, projectName: null,
  rank: id, sourcePath: null, sourceHeading: null, completedAt: null, startTime: null, durationMinutes: null, ...patch,
});

async function until<T>(read: () => T | null | undefined | false, label: string): Promise<T> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const value = read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out: ${label}\n${document.body.textContent?.slice(0, 1500)}`);
}

function openApp(root: string) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const reactRoot = createRoot(container);
  flushSync(() => reactRoot.render(<App adapter={vaultAdapter(root, true)} />));
  const column = (name: string) => container.querySelector(`.split-column.is-${name}`);
  return {
    container,
    column,
    async click(label: string, within: () => Element | null = () => container) {
      const button = await until(() => [...(within()?.querySelectorAll("button") ?? [])].find((item) => item.textContent?.trim() === label && !item.disabled), label);
      flushSync(() => (button as HTMLButtonElement).click());
    },
    close() { flushSync(() => reactRoot.unmount()); container.remove(); },
  };
}

test("hand over, send back, accept and undo, with the AI writing to the file in between", async () => {
  const root = mkdtempSync(join(tmpdir(), "aizbrain-split-"));
  const file = join(root, NOTE);
  const read = () => readFileSync(file, "utf8");
  mkdirSync(join(root, "收件匣"));
  writeFileSync(file, `\uFEFF# 待辦\r\n\r\n- [ ] #task 寫貼文 🌵 ⏳ ${localDateKey()}\r\n\r\n其他內容\r\n`);
  localStorage.clear();
  localStorage.setItem(UI_PREFERENCES_KEY, JSON.stringify({ language: "zh-TW", theme: "light" }));
  localStorage.setItem("second-brain.onboardingCompleted", "true");
  let app = openApp(root);
  const reopen = () => { app.close(); app = openApp(root); };
  const aiWrites = (line: string, tick = false) => {
    const lines = read().split("\r\n");
    const at = lines.findIndex((item) => item.includes("寫貼文"));
    let end = at + 1;
    while (end < lines.length && (lines[end] === "" || /^\s/.test(lines[end]!))) end += 1;
    lines.splice(end, 0, "", `  ### AI 工作紀錄 ${localDateKey()} 10:42（Codex）`, "", `  - 結果在哪：${line}`, "  - 下一步：看一遍", "");
    if (tick) lines[at] = lines[at]!.replace("- [ ]", "- [x]");
    writeFileSync(file, lines.join("\r\n"));
  };
  try {
    await app.click("試試看");
    await app.click("交給 AI", () => app.column("mine"));
    await until(() => read().includes("#to-ai"), "tag on disk");
    await until(() => app.column("ai")!.textContent!.includes("寫貼文"), "AI column");
    assert.ok(!app.column("mine")!.textContent!.includes("寫貼文"));
    await until(() => readIndex(root).includes("## Tasks for AI"), "index lists it");

    aiWrites("知識/貼文.md");
    reopen();
    await until(() => app.column("review")?.textContent?.includes("知識/貼文.md"), "result shown for review");
    await app.click("退回", () => app.column("review"));
    const box = await until(() => app.container.querySelector<HTMLTextAreaElement>(".split-reply textarea"), "reply box");
    box.value = "縮短一點";
    flushSync(() => box.form!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event));
    await until(() => read().includes("### 退回"), "feedback on disk");
    await until(() => app.column("ai")!.textContent!.includes("縮短一點"), "back with the AI");
    await until(() => readIndex(root).includes("縮短一點"), "the next AI sees what to change");

    aiWrites("知識/貼文v2.md", true);
    reopen();
    await until(() => app.column("review")?.textContent?.includes("貼文v2"), "ticked work still waits for review");
    await app.click("通過", () => app.column("review"));
    await until(() => read().includes('"aiOkAt"'), "accepted on disk");
    await until(() => !app.column("review")?.textContent?.includes("寫貼文"), "left the column");

    await until(() => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
      return !read().includes('"aiOkAt"');
    }, "undo withdraws acceptance");
    await until(() => app.column("review")?.textContent?.includes("寫貼文"), "back in review");

    const text = read();
    assert.ok(text.startsWith("\uFEFF# 待辦\r\n"));
    assert.ok(text.includes("🌵"));
    assert.ok(text.trimEnd().endsWith("其他內容"));
    assert.equal(text.replace(/\r\n/g, "").includes("\n"), false, "line endings kept");
  } finally {
    app.close();
    rmSync(root, { recursive: true, force: true });
  }
});

function readIndex(root: string): string {
  try { return readFileSync(join(root, ".ai/INDEX.md"), "utf8"); } catch { return ""; }
}

test("focus mode reports time worked, not time asleep or under a minute", async () => {
  mock.timers.enable({ apis: ["Date"], now: 0 });
  const spent: [string, number][] = [];
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const ticks: (() => void)[] = [];
  const realInterval = window.setInterval;
  window.setInterval = ((callback: () => void) => { ticks.push(callback); return 0; }) as unknown as typeof window.setInterval;
  const pass = (ms: number) => { mock.timers.setTime(Date.now() + ms); flushSync(() => ticks.forEach((run) => run())); };
  const press = async (label: string) => {
    flushSync(() => ([...container.querySelectorAll("button")].find((item) => item.textContent?.includes(label)) as HTMLButtonElement).click());
    await new Promise((resolve) => setImmediate(resolve));
  };
  try {
    flushSync(() => root.render(<FocusMode queue={[task("a"), task("b"), task("c")]} language="zh-TW" t={t}
      onComplete={(item, minutes) => { spent.push([`done ${item.id}`, minutes]); }}
      onTimeSpent={(item, minutes) => { spent.push([item.id!, minutes]); }}
      onOpenTask={() => undefined} onClose={() => undefined} />));
    for (let i = 0; i < 3; i += 1) pass(60_000);
    pass(8 * 3_600_000);
    await press("先跳過");
    pass(30_000);
    await press("先跳過");
    pass(60_000);
    pass(60_000);
    await press("完成，下一件");
    assert.deepEqual(spent, [["a", 3], ["done c", 2]]);
  } finally {
    mock.timers.reset();
    window.setInterval = realInterval;
    root.unmount();
    container.remove();
  }
});

test("the wrap-up says what you, the AI and the review pile came to", () => {
  const today = "2026-12-25";
  const log = "### AI 工作紀錄 2026-12-25 10:42（Codex）\n- 下一步：看";
  const tasks = [
    task("a", { toAi: true, body: log }),
    task("b", { toAi: true, status: "done", completedAt: today, aiOkAt: today }),
    task("c", { toAi: true }),
    task("d"),
  ];
  const summary = wrapUpSummary(tasks, today);
  assert.deepEqual([summary.aiDone, summary.toReview, summary.unfinished.map((item) => item.id)], [2, 1, ["d"]]);
  assert.deepEqual(focusQueue(tasks, []).map((item) => item.id), ["d"]);
  const container = document.createElement("div");
  const root = createRoot(container);
  const show = (items: BrainTaskSnapshot[], minutes: number) => flushSync(() => root.render(
    <WrapUpDialog tasks={items} today={today} focusMinutes={minutes} language="zh-TW" t={t} onMove={() => undefined} onLowerPriority={() => undefined} onClose={() => undefined} />));
  show(tasks, 180);
  assert.match(container.querySelector(".wrap-up-split")!.textContent!, /^你專注了 3.*，AI 完成 2 件，1 件等你驗收$/);
  show([task("d")], 0);
  assert.equal(container.querySelector(".wrap-up-split"), null);
  root.unmount();
});

test("focus minutes add up within a day and start over the next", () => {
  localStorage.clear();
  addFocusMinutes(localStorage, "2026-12-25", 20);
  addFocusMinutes(localStorage, "2026-12-25", 5);
  assert.equal(loadFocusMinutes(localStorage, "2026-12-25"), 25);
  assert.equal(loadFocusMinutes(localStorage, "2026-12-26"), 0);
});

test("the copied prompt names the task, the file and what to change", () => {
  const prompt = aiPrompt(task("a", { sourcePath: NOTE, body: "### 退回 2026-12-25 11:00\n\n縮短" }), t);
  for (const part of ["任務a", NOTE, "縮短", "工作紀錄"]) assert.ok(prompt.includes(part), part);
});
