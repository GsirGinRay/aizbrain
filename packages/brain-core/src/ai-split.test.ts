import assert from "node:assert/strict";
import test from "node:test";
import {
  acceptAiWork, aiFeedback, aiStage, formatTaskLine, handToAi, parseTaskLine, patchTaskLine, renderVaultIndex,
  sendBackToAi, takeBackFromAi, tasksForAi, tasksToReview, withAiAcceptance, type BrainTaskSnapshot,
} from "./index";

const task = (patch: Partial<BrainTaskSnapshot> = {}): BrainTaskSnapshot => ({
  id: "t1", title: "Write post", status: "todo", taskDate: "2026-12-25", priority: "normal", projectId: null, projectName: null,
  rank: "a", sourcePath: "Inbox/Inbox.md", sourceHeading: null, completedAt: null, startTime: null, durationMinutes: null, ...patch,
});
const LOG = "### AI work log 2026-12-25 10:42 (Codex)\n\n- Done: draft\n- Result: Knowledge/Post.md\n- Next: review";
const plain = '- [ ] #task Write post [[Launch]] ⏳ 2026-12-25 🌵 <!-- second-brain-task:{"id":"t1","status":"todo","rank":"a","custom":1} -->';
const parse = (line: string) => parseTaskLine(line, "Inbox/Inbox.md", 0)!;

test("#to-ai is a token, not part of the title, wherever it is typed", () => {
  for (const line of ["- [ ] #task #to-ai Write post", "- [ ] #task Write post #to-ai ⏳ 2026-12-25", "- [ ] #task Write post #TO-AI"]) {
    assert.equal(parse(line).title, "Write post");
    assert.equal(parse(line).toAi, true);
  }
  for (const title of ["Read #to-ai-notes", "Read x#to-ai", "Read #ai"]) {
    assert.equal(parse(`- [ ] #task ${title}`).title, title);
    assert.equal(parse(`- [ ] #task ${title}`).toAi, undefined);
  }
});

test("handing over and taking back restores the line byte for byte", () => {
  const handed = patchTaskLine(plain, handToAi(parse(plain)));
  assert.match(handed, /#to-ai/);
  assert.match(handed, /🌵/);
  assert.match(handed, /"custom":1/);
  assert.equal(parse(handed).aiLogs, 0);
  const back = patchTaskLine(handed, takeBackFromAi(parse(handed)));
  assert.equal(parse(back).toAi, undefined);
  assert.equal(back.replace(/<!--.*-->/, ""), plain.replace(/<!--.*-->/, ""));
  assert.doesNotMatch(back, /aiLogs/);
});

test("the marker fields survive edits and are written on new lines", () => {
  const handed = patchTaskLine(plain, { ...handToAi(parse(plain)), spentMinutes: 40 });
  const renamed = patchTaskLine(handed, { ...task(), title: "New", projectName: "Launch" });
  assert.deepEqual([parse(renamed).title, parse(renamed).toAi, parse(renamed).spentMinutes], ["New 🌵", true, 40]);
  const line = formatTaskLine(task({ toAi: true, aiLogs: 2, aiOkAt: "2026-12-25", spentMinutes: 5 }));
  const parsed = parse(line);
  assert.deepEqual([parsed.toAi, parsed.aiLogs, parsed.aiOkAt, parsed.spentMinutes], [true, 2, "2026-12-25", 5]);
  const unmarked = patchTaskLine("- [ ] #task Plain", { ...parse("- [ ] #task Plain"), spentMinutes: 3 });
  assert.equal(parse(unmarked).spentMinutes, 3);
});

test("renaming a task that starts with the tag keeps one title", () => {
  const line = "- [ ] #task #to-ai Write post ⏳ 2026-12-25";
  assert.equal(patchTaskLine(line, { ...parse(line), title: "Edit post" }).replace(/ <!--.*/, ""), "- [ ] #task #to-ai Edit post ⏳ 2026-12-25");
});

test("a new work log or a tick moves the task to review; older logs do not", () => {
  const handed = handToAi(task({ body: LOG }));
  assert.equal(aiStage(handed), "ai");
  assert.equal(aiStage({ ...handed, body: `${LOG}\n\n${LOG}` }), "review");
  assert.equal(aiStage({ ...handed, status: "done" }), "review");
  assert.equal(aiStage(task({ toAi: true, body: LOG })), "review", "typed by hand: any log counts");
  assert.equal(aiStage(task({ body: LOG })), null);
  assert.equal(aiStage(acceptAiWork({ ...handed, status: "done" }, "2026-12-25")), null);
});

test("sending back reopens the task, tells the AI what to change and waits for a new log", () => {
  const back = sendBackToAi(task({ toAi: true, status: "done", completedAt: "2026-12-25", body: LOG }), "# Shorter,\nplease", "2026-12-25 10:42", "en");
  assert.deepEqual([back.status, back.completedAt, aiStage(back)], ["todo", null, "ai"]);
  assert.equal(aiFeedback(back), "\\# Shorter, please");
  assert.ok(back.body!.startsWith(LOG));
  const answered = { ...back, body: `${back.body}\n\n${LOG}` };
  assert.equal(aiStage(answered), "review");
  assert.equal(aiFeedback(answered), null);
});

test("ticking a handed-over task in the app accepts it; an AI's own tick does not", () => {
  const open = task({ toAi: true, aiLogs: 0 });
  const done = { ...open, status: "done" as const, completedAt: "2026-12-25" };
  assert.equal(withAiAcceptance([open], [done], "2026-12-25")[0]!.aiOkAt, "2026-12-25");
  assert.equal(withAiAcceptance([done], [done], "2026-12-25")[0]!.aiOkAt, undefined);
  assert.equal(withAiAcceptance([open], [{ ...done, aiOkAt: null }], "2026-12-25")[0]!.aiOkAt, null, "an undo");
  assert.equal(withAiAcceptance([done], [{ ...open, aiOkAt: "2026-12-25" }], "2026-12-25")[0]!.aiOkAt, null);
  assert.equal(withAiAcceptance([task()], [task({ status: "done" })], "2026-12-25")[0]!.aiOkAt, undefined);
});

test("the AI list leaves out future tasks; review keeps every date", () => {
  const items = [task({ toAi: true }), task({ id: "t2", toAi: true, taskDate: "2026-12-26" }), task({ id: "t3", toAi: true, taskDate: null }), task({ id: "t4", toAi: true, taskDate: "2026-12-30", body: LOG })];
  assert.deepEqual(tasksForAi(items, "2026-12-25").map((item) => item.id), ["t1", "t3"]);
  assert.deepEqual(tasksToReview(items).map((item) => item.id), ["t4"]);
});

test("the index lists tasks for AI with what to change, and only when there are any", () => {
  const input = { today: "2026-12-25", generatedAt: "2026-12-25T00:00:00.000Z", projects: [], collections: [] };
  assert.doesNotMatch(renderVaultIndex({ ...input, tasks: [task()] }), /Tasks for AI/);
  const back = sendBackToAi(task({ toAi: true, body: LOG }), "Shorter", "2026-12-25 11:00", "en");
  const index = renderVaultIndex({ ...input, tasks: [back] });
  assert.match(index, /## Tasks for AI[\s\S]*\| Write post \| P4 \| ⏳ 2026-12-25 \| — \| Shorter \| Inbox\/Inbox.md \|/);
  const many = renderVaultIndex({ ...input, tasks: Array.from({ length: 12 }, (_, i) => task({ id: `m${i}`, toAi: true })) });
  assert.match(many, /2 (?:件沒列出|more not listed)/);
});

test("splitting ten thousand tasks is quick", () => {
  const many = Array.from({ length: 10_000 }, (_, i) => task({ id: `m${i}`, ...(i % 10 ? {} : { toAi: true, body: LOG }) }));
  const started = performance.now();
  tasksForAi(many, "2026-12-25");
  tasksToReview(many);
  const elapsed = performance.now() - started;
  // The goal is 50 ms; the limit leaves room for a busy test machine.
  assert.ok(elapsed < 200, `took ${elapsed} ms`);
});
