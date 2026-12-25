import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createDefaultRoutineTemplate, applyRoutineTemplate, formatTaskLine, parseTaskLine } from "./index";

const originalZone = process.env.TZ;
afterEach(() => {
  if (originalZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalZone;
});

test("a timed task without a zone gets this computer's zone", () => {
  process.env.TZ = "America/New_York";
  const parsed = parseTaskLine("- [ ] #task Call ⏳ 2026-10-20 ⏰ 09:30", "tasks.md", 0)!;
  assert.equal(parsed.timeZone, "America/New_York");
  const line = formatTaskLine({ ...parsed, id: "t1", rank: "a", timeZone: null });
  assert.match(line, /"timeZone":"America\/New_York"/);
});

test("a zone already written in the file is kept", () => {
  process.env.TZ = "America/New_York";
  const line = '- [ ] #task Call ⏰ 09:30 <!-- second-brain-task:{"id":"t1","startTime":"09:30","timeZone":"Asia/Taipei"} -->';
  assert.equal(parseTaskLine(line, "tasks.md", 0)?.timeZone, "Asia/Taipei");
});

test("starting the day creates tasks in this computer's zone", () => {
  process.env.TZ = "Europe/London";
  const template = createDefaultRoutineTemplate("11111111-1111-4111-8111-111111111111");
  const { created } = applyRoutineTemplate(template, [], "2026-10-20");
  assert.ok(created.length > 0);
  assert.ok(created.every((task) => task.timeZone === "Europe/London"));
});
