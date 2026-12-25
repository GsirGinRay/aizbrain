import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { BrainTaskSnapshot } from "@second-brain/brain-core";
import { localDateKey } from "@second-brain/brain-ui";
import { localMinutesOfDay } from "./day-schedule";
import { DEFAULT_REMINDER_SETTINGS, dueReminders } from "./reminders";
import { scheduleTask } from "./task-actions";

const originalZone = process.env.TZ;
afterEach(() => {
  if (originalZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalZone;
});

const task = (patch: Partial<BrainTaskSnapshot> = {}): BrainTaskSnapshot => ({
  id: "t1", title: "Call", status: "todo", taskDate: "2026-10-20", priority: "normal",
  projectId: null, projectName: null, rank: "a", sourcePath: null, sourceHeading: null,
  completedAt: null, startTime: "15:00", durationMinutes: 60, timeZone: "Asia/Taipei", ...patch,
});

test("today and the current time follow this computer's clock", () => {
  // 21:30 on the 20th in New York is already the 21st in Taipei.
  const evening = new Date("2026-10-21T01:30:00.000Z");
  process.env.TZ = "America/New_York";
  assert.equal(localDateKey(evening), "2026-10-20");
  assert.equal(localMinutesOfDay(evening), 21 * 60 + 30);
  process.env.TZ = "Asia/Taipei";
  assert.equal(localDateKey(evening), "2026-10-21");
  assert.equal(localMinutesOfDay(evening), 9 * 60 + 30);
});

test("reminders fire at the time shown on the task, wherever the computer is", () => {
  process.env.TZ = "America/New_York";
  const settings = { ...DEFAULT_REMINDER_SETTINGS, digestTime: null };
  // Earlier versions stamped every task with Asia/Taipei, so the stamp cannot
  // be trusted; the written time is what the user sees and means.
  assert.equal(dueReminders([task()], new Date(2026, 9, 20, 14, 50), settings, new Set(), "en").length, 1);
  assert.equal(dueReminders([task()], new Date("2026-10-20T14:50:00+08:00"), settings, new Set(), "en").length, 0);
});

test("the daily summary counts the local day", () => {
  process.env.TZ = "America/New_York";
  const settings = { ...DEFAULT_REMINDER_SETTINGS, digestTime: "21:00" };
  const [digest] = dueReminders([task({ startTime: null })], new Date(2026, 9, 20, 21, 0), settings, new Set(), "en");
  assert.equal(digest?.key, "digest:2026-10-20");
  assert.equal(digest?.body, "1 today");
});

test("a reminder on a daylight saving day keeps its written time", () => {
  process.env.TZ = "America/New_York";
  const settings = { ...DEFAULT_REMINDER_SETTINGS, digestTime: null };
  const spring = task({ taskDate: "2026-03-08", startTime: "09:00" });
  assert.equal(dueReminders([spring], new Date(2026, 2, 8, 8, 50), settings, new Set(), "en")[0]?.body, "Starts in 10 min (09:00)");
});

test("giving a task a time records this computer's zone", () => {
  process.env.TZ = "America/New_York";
  assert.equal(scheduleTask(task({ startTime: null, timeZone: null }), "2026-10-20", "09:00").timeZone, "America/New_York");
});
