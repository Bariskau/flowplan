//! Per-machine defaults for the agent CLIs: model, effort and permission
//! mode. Kept in `providers.json` next to the state file, never synced to
//! collaborators, and turned into command-line flags when a session starts.

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::agents::{self, SessionTool};

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct ProviderSettings {
    /// Empty means the CLI's own default.
    pub model: String,
    pub effort: String,
    pub permission_mode: String,
}

pub type ProviderMap = HashMap<String, ProviderSettings>;

/// What each CLI accepts. The UI offers exactly these, and anything else
/// read from disk is dropped rather than passed to a command line.
pub struct ProviderSpec {
    pub efforts: &'static [&'static str],
    pub permission_modes: &'static [&'static str],
    pub suggested_models: &'static [&'static str],
}

pub fn spec(tool: SessionTool) -> Option<ProviderSpec> {
    match tool {
        SessionTool::Claude => Some(ProviderSpec {
            efforts: &["low", "medium", "high", "xhigh", "max"],
            permission_modes: &["manual", "acceptEdits", "auto", "plan", "bypassPermissions"],
            suggested_models: &["fable", "opus", "sonnet", "haiku"],
        }),
        SessionTool::Codex => Some(ProviderSpec {
            efforts: &["minimal", "low", "medium", "high", "xhigh"],
            permission_modes: &["untrusted", "on-request", "never"],
            suggested_models: &[],
        }),
        SessionTool::Agy => Some(ProviderSpec {
            efforts: &["none", "low", "medium", "high", "xhigh", "max"],
            permission_modes: &["skip"],
            suggested_models: &[],
        }),
        SessionTool::Shell => None,
    }
}

fn file() -> PathBuf {
    crate::state::state_dir().join("providers.json")
}

/// A model name is a short identifier: letters, digits and `.-_:/[]`.
fn valid_model(model: &str) -> bool {
    !model.is_empty()
        && model.len() <= 80
        && !model.starts_with('-')
        && model.chars().all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':' | '/' | '[' | ']')
        })
}

/// Drop values the CLI would not accept, so a hand-edited file cannot
/// inject flags.
pub fn sanitize(tool: SessionTool, settings: &ProviderSettings) -> ProviderSettings {
    let Some(spec) = spec(tool) else {
        return ProviderSettings::default();
    };
    let model = settings.model.trim();
    ProviderSettings {
        model: if valid_model(model) {
            model.to_string()
        } else {
            String::new()
        },
        effort: if spec.efforts.contains(&settings.effort.as_str()) {
            settings.effort.clone()
        } else {
            String::new()
        },
        permission_mode: if spec
            .permission_modes
            .contains(&settings.permission_mode.as_str())
        {
            settings.permission_mode.clone()
        } else {
            String::new()
        },
    }
}

pub fn load() -> ProviderMap {
    std::fs::read_to_string(file())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

pub fn for_tool(tool: SessionTool) -> ProviderSettings {
    load()
        .get(tool.key())
        .map(|settings| sanitize(tool, settings))
        .unwrap_or_default()
}

/// The flags that carry the settings, placed before any prompt argument.
pub fn launch_args(tool: SessionTool, settings: &ProviderSettings) -> Vec<String> {
    let settings = sanitize(tool, settings);
    let mut args = Vec::new();
    match tool {
        SessionTool::Claude => {
            if !settings.model.is_empty() {
                args.extend(["--model".into(), settings.model]);
            }
            if !settings.effort.is_empty() {
                args.extend(["--effort".into(), settings.effort]);
            }
            if !settings.permission_mode.is_empty() {
                args.extend(["--permission-mode".into(), settings.permission_mode]);
            }
        }
        SessionTool::Codex => {
            if !settings.model.is_empty() {
                args.extend(["-m".into(), settings.model]);
            }
            if !settings.effort.is_empty() {
                args.extend([
                    "-c".into(),
                    format!("model_reasoning_effort=\"{}\"", settings.effort),
                ]);
            }
            if !settings.permission_mode.is_empty() {
                args.extend(["-a".into(), settings.permission_mode]);
            }
        }
        SessionTool::Agy => {
            if !settings.model.is_empty() {
                args.extend(["--model".into(), settings.model]);
            }
            if !settings.effort.is_empty() {
                args.extend(["--effort".into(), settings.effort]);
            }
            if settings.permission_mode == "skip" {
                args.push("--dangerously-skip-permissions".into());
            }
        }
        SessionTool::Shell => {}
    }
    args
}

#[tauri::command]
pub fn get_provider_settings() -> ProviderMap {
    let mut map = load();
    for tool in [SessionTool::Claude, SessionTool::Codex, SessionTool::Agy] {
        let clean = map
            .get(tool.key())
            .map(|s| sanitize(tool, s))
            .unwrap_or_default();
        map.insert(tool.key().to_string(), clean);
    }
    map
}

#[tauri::command]
pub fn set_provider_settings(
    tool: SessionTool,
    settings: ProviderSettings,
) -> Result<ProviderSettings, String> {
    if tool == SessionTool::Shell {
        return Err("The shell has no provider settings.".into());
    }
    let clean = sanitize(tool, &settings);
    let mut map = load();
    map.insert(tool.key().to_string(), clean.clone());
    let path = file();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(
        &tmp,
        serde_json::to_vec_pretty(&map).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    Ok(clean)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelOption {
    pub id: String,
    pub label: String,
}

/// Models to offer for a CLI. Antigravity lists its own; the others take
/// a few known aliases, and any name can still be typed in.
#[tauri::command]
pub async fn list_cli_models(tool: SessionTool) -> Vec<ModelOption> {
    tauri::async_runtime::spawn_blocking(move || {
        if tool == SessionTool::Agy {
            if let Some(program) = agents::find_binary(tool.binary()) {
                let mut command = Command::new(program);
                command.arg("models").env("PATH", agents::login_path());
                if let Some(out) = agents::run_with_timeout(&mut command, Duration::from_secs(8)) {
                    let text = String::from_utf8_lossy(&out);
                    let models: Vec<ModelOption> = text
                        .lines()
                        .filter_map(|line| {
                            let (id, label) = line.split_once('\t')?;
                            valid_model(id.trim()).then(|| ModelOption {
                                id: id.trim().to_string(),
                                label: label.trim().to_string(),
                            })
                        })
                        .collect();
                    if !models.is_empty() {
                        return models;
                    }
                }
            }
        }
        spec(tool)
            .map(|spec| {
                spec.suggested_models
                    .iter()
                    .map(|id| ModelOption {
                        id: id.to_string(),
                        label: id.to_string(),
                    })
                    .collect()
            })
            .unwrap_or_default()
    })
    .await
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_values_never_reach_the_command_line() {
        let dirty = ProviderSettings {
            model: "--dangerously-skip-permissions".into(),
            effort: "extreme".into(),
            permission_mode: "bypassPermissions; rm -rf /".into(),
        };
        assert!(launch_args(SessionTool::Claude, &dirty).is_empty());
    }

    #[test]
    fn settings_become_flags() {
        let settings = ProviderSettings {
            model: "opus".into(),
            effort: "high".into(),
            permission_mode: "acceptEdits".into(),
        };
        assert_eq!(
            launch_args(SessionTool::Claude, &settings),
            vec![
                "--model",
                "opus",
                "--effort",
                "high",
                "--permission-mode",
                "acceptEdits"
            ]
        );
        let codex = ProviderSettings {
            model: "gpt-5".into(),
            effort: "low".into(),
            permission_mode: String::new(),
        };
        assert_eq!(
            launch_args(SessionTool::Codex, &codex),
            vec!["-m", "gpt-5", "-c", "model_reasoning_effort=\"low\""]
        );
    }
}
