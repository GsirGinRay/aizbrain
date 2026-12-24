//! The "AI tools" card in Settings: the same install, uninstall and status as
//! `--aizbrain-hook`, for the open vault.

use crate::ai_hook::{app_binary, find_vault_root, hook_statuses, set_hook, HookState, HookTool};
use crate::error::NativeError;
use crate::{selected_root, AppState};
use serde::Serialize;
use std::path::Path;
use tauri::State;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiToolStatus {
    pub tool: String,
    pub state: String,
    /// The settings or plugin file the switch changes.
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiToolsStatus {
    /// Hooks need the AI handoff files; without them nothing can be connected.
    pub handoff_ready: bool,
    pub tools: Vec<AiToolStatus>,
}

fn status(tool: HookTool, state: HookState, path: &Path) -> AiToolStatus {
    let path = path.to_string_lossy();
    AiToolStatus {
        tool: tool.id().to_owned(),
        state: state.label().to_owned(),
        path: path.strip_prefix(r"\\?\").unwrap_or(&path).to_owned(),
    }
}

fn read_status(vault: &Path) -> AiToolsStatus {
    AiToolsStatus {
        handoff_ready: find_vault_root(vault).as_deref() == Some(vault),
        tools: hook_statuses(vault).into_iter().map(|(tool, state, path)| status(tool, state, &path)).collect(),
    }
}

fn change(vault: &Path, tool: &str, enabled: bool) -> Result<AiToolStatus, String> {
    let tool = HookTool::parse(tool).ok_or("unknown AI tool")?;
    let exe = app_binary().ok_or("cannot locate the app binary")?;
    let path = set_hook(vault, tool, &exe, enabled)?;
    Ok(status(tool, crate::ai_hook::hook_state(&path, tool), &path))
}

#[tauri::command]
pub fn ai_tools_status(state: State<'_, AppState>) -> Result<AiToolsStatus, NativeError> {
    Ok(read_status(&selected_root(&state)?))
}

/// Fails with the installer's own words, such as "… is not valid JSON; left unchanged".
#[tauri::command]
pub fn set_ai_tool(tool: String, enabled: bool, state: State<'_, AppState>) -> Result<AiToolStatus, String> {
    let vault = selected_root(&state).map_err(|error| error.to_string())?;
    change(&vault, &tool, enabled)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn vault() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join(".ai")).unwrap();
        fs::write(dir.path().join(".ai/INSTRUCTIONS.md"), "# Second Brain — INSTRUCTIONS (Canonical)\n").unwrap();
        dir
    }

    fn state_of(vault: &Path, tool: &str) -> Option<String> {
        read_status(vault).tools.into_iter().find(|item| item.tool == tool).map(|item| item.state)
    }

    #[test]
    fn a_switch_installs_uninstalls_and_reports_the_file_it_changed() {
        let dir = vault();
        assert!(read_status(dir.path()).handoff_ready);
        for tool in ["claude", "antigravity", "opencode"] {
            assert_eq!(state_of(dir.path(), tool).as_deref(), Some("not-connected"));
            let on = change(dir.path(), tool, true).unwrap();
            assert_eq!((on.tool.as_str(), on.state.as_str()), (tool, "connected"));
            assert!(Path::new(&on.path).is_file(), "{}", on.path);
            assert_eq!(state_of(dir.path(), tool).as_deref(), Some("connected"));
            assert_eq!(change(dir.path(), tool, false).unwrap().state, "not-connected");
        }
    }

    #[test]
    fn gemini_is_listed_only_while_its_hooks_are_there_to_remove() {
        let dir = vault();
        assert_eq!(state_of(dir.path(), "gemini"), None);
        change(dir.path(), "gemini", true).unwrap();
        assert_eq!(state_of(dir.path(), "gemini").as_deref(), Some("connected"));
    }

    #[test]
    fn a_failed_switch_says_why_and_changes_nothing() {
        let dir = vault();
        fs::create_dir_all(dir.path().join(".claude")).unwrap();
        fs::write(dir.path().join(".claude/settings.json"), "{ not json").unwrap();
        assert!(change(dir.path(), "claude", true).unwrap_err().contains("not valid JSON"));
        assert_eq!(state_of(dir.path(), "claude").as_deref(), Some("invalid"));
        assert!(change(dir.path(), "cursor", true).is_err());

        let plain = tempfile::tempdir().unwrap();
        assert!(!read_status(plain.path()).handoff_ready);
        assert!(change(plain.path(), "claude", true).is_err());
    }

    #[test]
    fn the_status_uses_the_frontend_camel_case_contract() {
        let dir = vault();
        let value = serde_json::to_value(read_status(dir.path())).unwrap();
        assert_eq!(value["handoffReady"], true);
        assert_eq!(value["tools"][0]["tool"], "claude");
        assert!(value["tools"][0]["path"].as_str().unwrap().ends_with("settings.json"));
    }
}
