//! How agents reach FlowPlan over MCP, and what they may do with project
//! folders. Stored per machine in `<state_dir>/mcp.json`.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// What `create_plan` does with a folder FlowPlan doesn't know yet.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NewFolderPolicy {
    /// Add it as a project (the folder must exist).
    #[default]
    Create,
    /// Refuse it: plans may only go into projects already in FlowPlan.
    ExistingOnly,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct McpSettings {
    pub new_folder_policy: NewFolderPolicy,
    /// Where a plan goes when the agent names no project at all.
    pub default_project_id: Option<String>,
}

fn file() -> PathBuf {
    crate::state::state_dir().join("mcp.json")
}

pub fn load() -> McpSettings {
    std::fs::read_to_string(file())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn save(settings: &McpSettings) -> Result<(), String> {
    let path = file();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_mcp_settings() -> McpSettings {
    load()
}

#[tauri::command]
pub fn set_mcp_settings(settings: McpSettings) -> Result<McpSettings, String> {
    save(&settings)?;
    Ok(settings)
}

/// Everything the Settings screen needs to show how to connect an agent.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpConnectionInfo {
    pub http_url: String,
    /// The app binary, started with `--mcp-stdio` for clients that only speak stdio.
    pub stdio_command: Option<String>,
    pub stdio_args: Vec<String>,
    /// Claude Desktop's config file on this OS, when known.
    pub claude_desktop_config: Option<String>,
}

#[tauri::command]
pub fn mcp_connection_info() -> McpConnectionInfo {
    let claude_desktop_config = dirs::config_dir().map(|dir| {
        dir.join("Claude")
            .join("claude_desktop_config.json")
            .to_string_lossy()
            .into_owned()
    });
    McpConnectionInfo {
        http_url: format!("http://127.0.0.1:{}/mcp", crate::server::SERVER_PORT),
        stdio_command: std::env::current_exe()
            .ok()
            .map(|exe| exe.to_string_lossy().into_owned()),
        stdio_args: vec!["--mcp-stdio".into()],
        claude_desktop_config,
    }
}

/// Checks an agent-supplied folder: absolute, existing and a directory.
pub fn check_folder(raw: &str) -> Result<(), String> {
    let path = Path::new(raw.trim());
    if !path.is_absolute() {
        return Err(format!(
            "'{raw}' is not an absolute path. Pass the absolute path of your working directory, e.g. /Users/me/code/app."
        ));
    }
    match std::fs::metadata(path) {
        Ok(meta) if meta.is_dir() => Ok(()),
        Ok(_) => Err(format!(
            "'{raw}' is a file, not a folder. Pass the project's root folder."
        )),
        Err(_) => Err(format!(
            "The folder '{raw}' does not exist on this machine."
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folders_must_exist_and_be_absolute() {
        let dir = std::env::temp_dir();
        assert!(check_folder(&dir.to_string_lossy()).is_ok());
        assert!(check_folder("code/app").is_err());
        assert!(check_folder("/definitely/not/here/flowplan").is_err());
    }

    #[test]
    fn settings_read_back() {
        let text = r#"{"newFolderPolicy":"existing_only","defaultProjectId":"project_1"}"#;
        let parsed: McpSettings = serde_json::from_str(text).unwrap();
        assert_eq!(parsed.new_folder_policy, NewFolderPolicy::ExistingOnly);
        assert_eq!(parsed.default_project_id.as_deref(), Some("project_1"));
        assert_eq!(
            serde_json::from_str::<McpSettings>("{}").unwrap(),
            McpSettings::default()
        );
    }
}
