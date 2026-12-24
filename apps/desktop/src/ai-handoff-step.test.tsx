import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import type { NativeAdapter } from "./ipc";
import { translate, UI_PREFERENCES_KEY, type UiLanguage } from "./ui-preferences";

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

const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const HANDOFF_FILES = [".ai/INSTRUCTIONS.md", "CLAUDE.md", "AGENTS.md", "GEMINI.md", "QWEN.md"];
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Disk-backed adapter that, like the native one, hides dot folders and the root entry files from scans. */
function vaultAdapter(root: string, selected = false): NativeAdapter {
  const scan = (dir = root): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith(".") || HANDOFF_FILES.includes(entry.name)) return [];
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return scan(full);
    return entry.name.endsWith(".md") ? [relative(root, full).replace(/\\/g, "/")] : [];
  });
  return {
    async getDiagnostics() {
      return {
        selectedVault: selected ? root : null,
        watcherStatus: "watching",
        keyFingerprint: "sha256:" + "0".repeat(64),
        keyBackend: "memory",
        recoveryStatus: "ok",
        closeBehavior: "exit",
        autostartEnabled: false,
      };
    },
    async scanVault() {
      return scan().map((relativePath) => {
        const bytes = readFileSync(join(root, relativePath));
        return { relativePath, sha256: sha256(bytes), bytes: bytes.length, hasBom: false, newline: "lf" as const };
      });
    },
    async readMarkdownFiles(paths) {
      return paths.map((relativePath) => {
        const bytes = readFileSync(join(root, relativePath));
        return { relativePath, sha256: sha256(bytes), bytesBase64: bytes.toString("base64") };
      });
    },
    async applyMarkdownChanges(changes) {
      for (const change of changes) {
        const target = join(root, change.relativePath);
        const current = existsSync(target) ? sha256(readFileSync(target)) : EMPTY_SHA256;
        if (current !== change.expectedSha256.toLowerCase()) throw new Error("HASH_PRECONDITION");
      }
      for (const change of changes) {
        const target = join(root, change.relativePath);
        if (change.operation === "delete") rmSync(target);
        else {
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, Buffer.from(change.replacementBase64, "base64"));
        }
      }
      return { journalPath: "journal.json", backupPath: "backup.zip" };
    },
    async pickVaultFolder() { return root; },
    async selectVault() { selected = true; return { vaultId: "vault-1", root }; },
    async setAutostart() { /* no-op */ },
    async setCloseBehavior() { /* no-op */ },
    async loadRoutineTemplate() { return null; },
    async saveRoutineTemplate() { /* no-op */ },
  };
}

async function until<T>(read: () => T | null | undefined | false, label: string): Promise<T> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const value = read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out: ${label}\n${document.body.textContent?.slice(0, 1500)}`);
}

async function firstRun(files: Record<string, string>, language: UiLanguage, options: { onboarded?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "aizbrain-first-run-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  localStorage.clear();
  localStorage.setItem(UI_PREFERENCES_KEY, JSON.stringify({ language, theme: "light" }));
  if (options.onboarded) localStorage.setItem("second-brain.onboardingCompleted", "true");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const reactRoot = createRoot(container);
  const adapter = vaultAdapter(root);
  flushSync(() => reactRoot.render(<App adapter={adapter} />));
  const t = (key: string, values?: Record<string, string | number>) => translate(language, key, values);
  const button = (key: string) => [...container.querySelectorAll("button")]
    .find((item) => item.textContent?.trim() === t(key) && !item.disabled);
  return {
    root, container, adapter, t, button,
    step: () => container.querySelector(".ai-handoff-modal"),
    async click(key: string) {
      const target = await until(() => button(key), `button ${key}`);
      flushSync(() => target.click());
    },
    has: (path: string) => existsSync(join(root, path)),
    read: (path: string) => readFileSync(join(root, path), "utf8"),
    cleanup() {
      flushSync(() => reactRoot.unmount());
      container.remove();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("a new folder: after the samples, one click adds the handoff files and ends on the two questions", async () => {
  const app = await firstRun({}, "en");
  try {
    await app.click("onboarding.chooseFolder");
    await until(() => app.button("arch.reviewConfirm"), "sample review");
    assert.equal(app.step(), null, "one dialog at a time");
    await app.click("arch.reviewConfirm");

    const offer = await until(app.step, "handoff offer");
    for (const name of [...HANDOFF_FILES, "Claude Code", "Codex", "Antigravity"]) assert.ok(offer.textContent!.includes(name), name);
    for (const path of HANDOFF_FILES) assert.ok(!app.has(path), `${path} is opt-in`);

    await app.click("aiHandoff.create");
    await until(() => app.button("aiHandoff.finish"), "done screen");
    for (const path of HANDOFF_FILES) assert.ok(app.has(path), path);
    const done = app.step()!.textContent!;
    assert.ok(done.includes("What should I work on today?"));
    assert.ok(done.includes("Where did we leave off?"));
    assert.ok(done.includes(app.root));
    assert.ok(!done.includes(app.t("aiHandoff.line")), "nothing to link by hand");
    assert.ok(!done.includes(app.t("aiHandoff.needTask")), "the samples include tasks for today");
    await until(() => app.has(".ai/INDEX.md"), "index");

    await app.click("aiHandoff.finish");
    assert.equal(app.step(), null);
  } finally {
    app.cleanup();
  }
});

test("an existing Obsidian vault can skip everything and gets no handoff files", async () => {
  const note = "# 讀書筆記\n\n[[另一則]]\n";
  const app = await firstRun({ ".obsidian/app.json": "{}", "筆記/讀書.md": note }, "zh-TW");
  try {
    await app.click("onboarding.chooseFolder");
    await until(() => app.button("arch.reviewConfirm"), "sample review");
    await app.click("app.cancel");
    await until(app.step, "handoff offer");
    await app.click("aiHandoff.skip");
    assert.equal(app.step(), null);
    for (const path of HANDOFF_FILES) assert.ok(!app.has(path), path);
    assert.equal(app.read("筆記/讀書.md"), note);
  } finally {
    app.cleanup();
  }
});

test("an existing Obsidian vault keeps its notes and is told to add a task when today is empty", async () => {
  const note = "# 讀書筆記\n\n[[另一則]]\n";
  const app = await firstRun({ ".obsidian/app.json": "{}", "筆記/讀書.md": note }, "zh-TW");
  try {
    await app.click("onboarding.chooseFolder");
    await until(() => app.button("arch.reviewConfirm"), "sample review");
    await app.click("app.cancel");
    await app.click("aiHandoff.create");
    await until(() => app.button("aiHandoff.finish"), "done screen");
    const done = app.step()!.textContent!;
    assert.ok(done.includes("今天該做什麼？"));
    assert.ok(done.includes("做到哪了？"));
    assert.ok(done.includes(app.t("aiHandoff.needTask")));
    for (const path of HANDOFF_FILES) assert.ok(app.has(path), path);
    assert.equal(app.read("筆記/讀書.md"), note);
    assert.equal(app.read(".obsidian/app.json"), "{}");
  } finally {
    app.cleanup();
  }
});

test("an existing CLAUDE.md is never edited: the step shows the line to add and copies it", async () => {
  const own = "# My rules\r\n\r\nAlways answer in French.\r\n";
  const app = await firstRun({ "CLAUDE.md": own }, "en");
  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => { copied.push(text); } }, configurable: true });
  try {
    await app.click("onboarding.chooseFolder");
    await app.click("arch.reviewConfirm");
    const offer = await until(app.step, "handoff offer");
    assert.ok(offer.textContent!.includes(app.t("aiHandoff.keeps", { files: "CLAUDE.md" })));
    assert.ok(![...offer.querySelectorAll(".review-list code")].some((item) => item.textContent === "CLAUDE.md"));

    await app.click("aiHandoff.create");
    await until(() => app.button("aiHandoff.finish"), "done screen");
    assert.equal(app.read("CLAUDE.md"), own);
    assert.ok(app.has("AGENTS.md"));
    assert.ok(app.step()!.textContent!.includes(app.t("aiHandoff.addLine", { files: "CLAUDE.md" })));

    const copy = app.step()!.querySelector<HTMLButtonElement>(".ai-handoff-copy button")!;
    flushSync(() => copy.click());
    await until(() => copy.textContent?.includes(app.t("aiHandoff.copied")), "copied feedback");
    assert.deepEqual(copied, ["Read .ai/INSTRUCTIONS.md first."]);
  } finally {
    Reflect.deleteProperty(navigator, "clipboard");
    app.cleanup();
  }
});

test("a failed write says so in the step and offers what is still missing", async () => {
  const app = await firstRun({}, "en");
  try {
    await app.click("onboarding.chooseFolder");
    await app.click("arch.reviewConfirm");
    await until(app.step, "handoff offer");
    // Another program adds the file between the offer and the click.
    writeFileSync(join(app.root, "AGENTS.md"), "mine\n");
    await app.click("aiHandoff.create");
    const alert = await until(() => app.step()?.querySelector("[role='alert']"), "error in the step");
    assert.match(alert.textContent!, /HASH_PRECONDITION/);
    assert.ok(!app.has("CLAUDE.md"));

    await app.click("aiHandoff.create");
    await until(() => app.button("aiHandoff.finish"), "done screen");
    assert.equal(app.read("AGENTS.md"), "mine\n");
    assert.ok(app.has("CLAUDE.md"));
  } finally {
    app.cleanup();
  }
});

test("choosing the first folder later from Settings makes the same offer, but switching folders does not", async () => {
  const app = await firstRun({}, "en", { onboarded: true });
  try {
    const settings = await until(() => [...app.container.querySelectorAll("button")].find((item) => item.textContent?.trim() === app.t("view.sync")), "settings");
    flushSync(() => settings.click());
    const browse = await until(() => app.container.querySelector<HTMLButtonElement>(".browse-button"), "browse button");
    flushSync(() => browse.click());
    await until(app.step, "handoff offer");
    await app.click("aiHandoff.skip");
    await until(() => !browse.disabled, "idle");
    flushSync(() => browse.click());
    await until(() => !browse.disabled, "second choice finished");
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(app.step(), null);
  } finally {
    app.cleanup();
  }
});
