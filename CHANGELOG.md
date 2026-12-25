# Changelog

Older versions are on the [releases page](https://github.com/GsirGinRay/aizbrain/releases).

## 0.11.0 (2026-12-25)

- Today has a work split: Mine, For AI and To review. Hand a task over with a button, by dragging, or by typing `#to-ai`; when the AI writes its work log or ticks the task, it waits in To review until you accept it or send it back with a note. The AI sees that note next time.
- Tasks for AI are listed in `.ai/INDEX.md`, by the session-start hooks, and in `get_today` from the MCP server.
- Focus mode saves the time you spent on each task in the Markdown file. Wrap up shows your focus time, what the AI finished and what is left to review.
- Today, the current time and reminders follow your computer's time zone. They were fixed to Taipei time, so elsewhere the day changed and reminders fired at the wrong hour. Task times stay as written.
- The line for the current time moves while the app is open, and the app turns to the new day at midnight.

## 0.10.0 (2026-12-25)

- After you choose your first folder, one optional step adds the AI handoff files, lists the AI tools that read them, and gives you two questions to try. Your own `CLAUDE.md` or `AGENTS.md` is never edited; you get one line to copy.
- The folder path shown after the AI handoff step and in Settings no longer starts with `\\?\` on Windows, so you can copy it.
- The first-run file review says that the automatic index `.ai/INDEX.md` stays when you cancel.
- Small labels and the sync status in Settings follow the interface language.
- Phone: edit a task's title, date, time, project and notes.
- Phone: name a new project from the project list when adding or editing a task.
- Phone: the list opens on today, with overdue tasks folded below it.
- Phone: new tasks are for today unless you type a date or choose "No date", and show in the list right away.
- The weekly review has a Copy as Markdown button.
- Month view stays readable next to the day panel: titles wrap to two lines, and narrow cells show coloured dots and a count.
- Settings has an AI tools section: one switch per tool connects or disconnects its hooks and shows the file it changed.
- OpenCode gets today's context and the write-back reminder through a plugin: `aizbrain hook install opencode`, or `--aizbrain-hook install opencode` with the app. `aizbrain init` adds it by default.
- The app builds and runs on Linux (`.deb` and AppImage, as CI artifacts for now). Its private key is sealed with a key from the desktop keyring, or from a file only you can read when there is no keyring.
- `--aizbrain-hook status <tool> <vault folder>` says whether a tool is connected.

## CLI 0.2.0 (2026-12-25)

- `aizbrain init` connects OpenCode by default, and `aizbrain hook install opencode` adds it to an existing folder. It needs OpenCode 1.18.29 or newer, or OpenCode 2.

## CLI 0.1.1

- `aizbrain` no longer connects or lists Gemini CLI. Folders that already have its hooks can still run `aizbrain hook uninstall gemini`.

## 0.9.6 (2026-11-02)
- No changes to the app. The website and README now cover local files and the one-task-a-day habit.

## 0.9.5 (2026-11-02)

- New `aizbrain` command: `npx aizbrain init` sets up an AI-handoff folder without the desktop app, with hooks and an MCP server.
- New website at [aizbrain.com](https://aizbrain.com).
- English interface: the remaining Chinese is gone from status and error messages, dialogs, the calendar, routine template and task labels.
- English vaults: prompts under `Prompts/` are counted and exported, imports land there, and a new inbox gets an English heading.

## 0.9.4 (2026-10-27)

- Updating from an old Second Brain Workspace install keeps your Start menu and desktop shortcuts.
- Reminder and folder-picker text no longer assumes Windows.

## 0.9.3 (2026-10-26)

- AIzBrain runs on Mac, on Apple Silicon and Intel, with the phone inbox and automatic updates.

## 0.9.2 (2026-10-26)

- The sidebar shows AIzBrain in English and 第二大腦 in Chinese.
- The phone inbox keeps Send on screen at large text sizes and updates itself when you return to it.

## 0.9.1 (2026-10-25)

- Tasks an AI ticks off appear under Done today.
- The AI index understands work logs written on one line.

## 0.9.0 (2026-10-25)

- Renamed to aizbrain, the second brain you share with every AI. Folders and settings stay the same.
- AI handoff gains "write back when you finish", recent handoffs in `.ai/INDEX.md`, and `GEMINI.md` and `QWEN.md` entry files.
- New folders are named in the interface language (`Inbox`, `Projects`, `Knowledge` in English).
- `--aizbrain-hook` installs hooks for Claude Code, Codex, Grok Build and Antigravity.
