/** Test helper: a vault on disk behind the native adapter interface. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { NativeAdapter } from "./ipc";

const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
export const HANDOFF_FILES = [".ai/INSTRUCTIONS.md", "CLAUDE.md", "AGENTS.md", "GEMINI.md", "QWEN.md"];
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Disk-backed adapter that, like the native one, hides dot folders and the root entry files from scans. */
export function vaultAdapter(root: string, selected = false): NativeAdapter {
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
