import assert from "node:assert/strict";
import test from "node:test";
import type { BrainTaskSnapshot } from "@second-brain/brain-core";
import { translate } from "./ui-preferences";
import { completionStreak, overdueCount, weeklyReview, weeklyReviewMarkdown } from "./weekly-review";

const task = (id: string, patch: Partial<BrainTaskSnapshot> = {}): BrainTaskSnapshot => ({
  id,
  title: id,
  status: "todo",
  taskDate: "2026-10-20",
  priority: "normal",
  projectId: null,
  projectName: null,
  rank: id,
  sourcePath: null,
  sourceHeading: null,
  completedAt: null,
  startTime: null,
  durationMinutes: null,
  ...patch,
});

const done = (id: string, completedAt: string, patch: Partial<BrainTaskSnapshot> = {}) =>
  task(id, { status: "done", completedAt, ...patch });

// 2026-10-21 is a Wednesday; the week starts on Monday 10-19.
const TODAY = "2026-10-21";

test("the current week counts completions per day up to today", () => {
  const review = weeklyReview([
    done("a", "2026-10-19", { projectName: "官網", durationMinutes: 60 }),
    done("b", "2026-10-21", { projectName: "官網" }),
    done("c", "2026-10-21", { projectName: "課程", durationMinutes: 30 }),
    done("d", "2026-10-18"),
    task("e"),
  ], TODAY);
  assert.equal(review.start, "2026-10-19");
  assert.equal(review.end, TODAY);
  assert.deepEqual(review.days.map((day) => day.count), [1, 0, 2, 0, 0, 0, 0]);
  assert.deepEqual(review.days.map((day) => day.future), [false, false, false, true, true, true, true]);
  assert.equal(review.done, 3);
  assert.equal(review.estimatedMinutes, 90);
  assert.equal(review.unestimated, 1);
  assert.deepEqual(review.projects, [{ name: "官網", count: 2 }, { name: "課程", count: 1 }]);
  assert.equal(review.unassigned, 0);
  assert.equal(review.isCurrentWeek, true);
});

test("the comparison uses the same weekdays of the previous week", () => {
  const review = weeklyReview([
    done("mon", "2026-10-12"),
    done("wed", "2026-10-14"),
    done("thu", "2026-10-15"),
  ], TODAY);
  assert.equal(review.previousDone, 2, "Thursday is after today's weekday, so it is left out");
});

test("an earlier week covers Monday to Sunday", () => {
  const review = weeklyReview([done("sun", "2026-10-18"), done("mon", "2026-10-12")], TODAY, 1);
  assert.equal(review.start, "2026-10-12");
  assert.equal(review.end, "2026-10-18");
  assert.equal(review.done, 2);
  assert.ok(review.days.every((day) => !day.future));
  assert.equal(review.isCurrentWeek, false);
});

test("the streak keeps going while today has nothing done yet", () => {
  const tasks = [done("a", "2026-10-18"), done("b", "2026-10-19"), done("c", "2026-10-20")];
  assert.equal(completionStreak(tasks, TODAY), 3);
  assert.equal(completionStreak([...tasks, done("d", TODAY)], TODAY), 4);
  assert.equal(completionStreak([done("a", "2026-10-19")], TODAY), 0);
});

test("overdue counts open dated tasks before today, not waiting ones", () => {
  assert.equal(overdueCount([
    task("late", { taskDate: "2026-10-20" }),
    task("wait", { taskDate: "2026-10-01", status: "waiting" }),
    task("today", { taskDate: TODAY }),
    done("old", "2026-10-02", { taskDate: "2026-10-01" }),
  ], TODAY), 1);
});

const markdown = (tasks: BrainTaskSnapshot[], language: "zh-TW" | "en", offset = 0) => weeklyReviewMarkdown({
  review: weeklyReview(tasks, TODAY, offset),
  streak: completionStreak(tasks, TODAY),
  overdue: overdueCount(tasks, TODAY),
  language,
  t: (key, values) => translate(language, key, values),
});

test("the review copies as Markdown with stats, days, projects and finished tasks", () => {
  const tasks = [
    done("Send invoice", "2026-10-21"),
    done("Ship the site", "2026-10-19", { projectName: "Website", durationMinutes: 60 }),
    task("Late one", { taskDate: "2026-10-20" }),
  ];
  assert.equal(markdown(tasks, "en"), `# Weekly review 2026-10-19 – 2026-10-21

- **2** tasks done (2 more than the same days last week)
- **1 h** estimated time put in (1 done without an estimate)
- **1** day streak
- 1 overdue right now

## Done per day

| Mon | Tue | Wed | Thu | Fri | Sat | Sun |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 0 | 1 | – | – | – | – |

## By project

- Website: 1
- No project: 1

## Finished tasks

- 2026-10-19 (Mon) Ship the site · Website
- 2026-10-21 (Wed) Send invoice
`);
});

test("the copied Markdown follows the interface language and never adds checkboxes", () => {
  const text = markdown([done("寫週報", "2026-10-20", { projectName: "官網" })], "zh-TW");
  assert.match(text, /^# 每週回顧 2026-10-19 – 2026-10-21\n/);
  assert.match(text, /- \*\*1\*\* 件完成（比上週同期多 1 件）/);
  assert.match(text, /- 2026-10-20（二） 寫週報 · 官網/);
  assert.doesNotMatch(text, /\[[ x]\]/);
});

test("an earlier week leaves out today's streak and overdue count, and an empty one says so", () => {
  const text = markdown([task("late", { taskDate: "2026-10-01" })], "en", 1);
  assert.doesNotMatch(text, /streak|overdue/);
  assert.match(text, /Nothing finished in this week yet\./);
  assert.doesNotMatch(text, /##/);
});
