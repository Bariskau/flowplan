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
    /// (id, label) offered when the CLI's own model list cannot be read.
    pub suggested_models: &'static [(&'static str, &'static str)],
}

pub fn spec(tool: SessionTool) -> Option<ProviderSpec> {
    match tool {
        SessionTool::Claude => Some(ProviderSpec {
            efforts: &["low", "medium", "high", "xhigh", "max"],
            permission_modes: &["manual", "acceptEdits", "auto", "plan", "bypassPermissions"],
            suggested_models: &[
                ("claude-fable-5-2", "Fable 5.2"),
                ("claude-opus-5-5", "Opus 5.5"),
                ("claude-sonnet-5-5", "Sonnet 5.5"),
                ("claude-haiku-5-5", "Haiku 5.5"),
            ],
        }),
        SessionTool::Codex => Some(ProviderSpec {
            efforts: &["minimal", "low", "medium", "high", "xhigh"],
            permission_modes: &["untrusted", "on-request", "never", "auto", "bypass"],
            suggested_models: &[],
        }),
        SessionTool::Agy => Some(ProviderSpec {
            efforts: &["none", "low", "medium", "high", "xhigh", "max"],
            permission_modes: &["accept-edits", "auto", "plan", "skip"],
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
            match settings.permission_mode.as_str() {
                "" => {}
                // A reviewer approves inside the workspace sandbox.
                "auto" => args.push("--approve-for-me".into()),
                "bypass" => args.push("--dangerously-bypass-approvals-and-sandbox".into()),
                mode => args.extend(["-a".into(), mode.to_string()]),
            }
        }
        SessionTool::Agy => {
            if !settings.model.is_empty() {
                args.extend(["--model".into(), settings.model]);
            }
            if !settings.effort.is_empty() {
                args.extend(["--effort".into(), settings.effort]);
            }
            match settings.permission_mode.as_str() {
                "" => {}
                "skip" => args.push("--dangerously-skip-permissions".into()),
                mode => args.extend(["--mode".into(), mode.to_string()]),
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

/// Models Claude Code lists itself: its cached model catalog, the
/// main models first. None when the cache is missing or unreadable.
fn claude_catalog() -> Option<Vec<ModelOption>> {
    let dir = dirs::home_dir()?.join(".claude/cache/model-catalog");
    let newest = std::fs::read_dir(dir)
        .ok()?
        .filter_map(Result::ok)
        .filter(|entry| entry.file_name().to_string_lossy().ends_with("-cc.json"))
        .max_by_key(|entry| entry.metadata().and_then(|meta| meta.modified()).ok())?;
    let json: serde_json::Value =
        serde_json::from_slice(&std::fs::read(newest.path()).ok()?).ok()?;
    let models = json.pointer("/catalog/config/models")?.as_array()?;
    let mut main = Vec::new();
    let mut more = Vec::new();
    for model in models {
        let (Some(id), Some(name)) = (model["id"].as_str(), model["name"].as_str()) else {
            continue;
        };
        if !valid_model(id) {
            continue;
        }
        let option = ModelOption {
            id: id.to_string(),
            label: name.to_string(),
        };
        if model["section"].as_str() == Some("main") {
            main.push(option);
        } else {
            more.push(option);
        }
    }
    main.extend(more);
    (!main.is_empty()).then_some(main)
}

/// Models Codex lists itself: its cached model list, the visible ones in
/// its own order.
fn codex_catalog() -> Option<Vec<ModelOption>> {
    let path = dirs::home_dir()?.join(".codex/models_cache.json");
    let json: serde_json::Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    let mut models: Vec<(i64, ModelOption)> = json["models"]
        .as_array()?
        .iter()
        .filter(|model| model["visibility"].as_str() == Some("list"))
        .filter_map(|model| {
            let id = model["slug"].as_str()?;
            valid_model(id).then(|| {
                (
                    model["priority"].as_i64().unwrap_or(i64::MAX),
                    ModelOption {
                        id: id.to_string(),
                        label: model["display_name"].as_str().unwrap_or(id).to_string(),
                    },
                )
            })
        })
        .collect();
    models.sort_by_key(|(priority, _)| *priority);
    let models: Vec<ModelOption> = models.into_iter().map(|(_, model)| model).collect();
    (!models.is_empty()).then_some(models)
}

/// Antigravity prints its models with `agy models`.
fn agy_catalog() -> Option<Vec<ModelOption>> {
    let program = agents::find_binary(SessionTool::Agy.binary())?;
    let mut command = Command::new(program);
    command.arg("models").env("PATH", agents::login_path());
    let out = agents::run_with_timeout(&mut command, Duration::from_secs(8))?;
    let models: Vec<ModelOption> = String::from_utf8_lossy(&out)
        .lines()
        .filter_map(|line| {
            let (id, label) = line.split_once('\t')?;
            valid_model(id.trim()).then(|| ModelOption {
                id: id.trim().to_string(),
                label: label.trim().to_string(),
            })
        })
        .collect();
    (!models.is_empty()).then_some(models)
}

/// Models to offer for a CLI, as the CLI itself lists them where it keeps
/// a list, with their versions. Any name can still be typed in.
#[tauri::command]
pub async fn list_cli_models(tool: SessionTool) -> Vec<ModelOption> {
    tauri::async_runtime::spawn_blocking(move || {
        let listed = match tool {
            SessionTool::Claude => claude_catalog(),
            SessionTool::Codex => codex_catalog(),
            SessionTool::Agy => agy_catalog(),
            SessionTool::Shell => None,
        };
        listed.unwrap_or_else(|| {
            spec(tool)
                .map(|spec| {
                    spec.suggested_models
                        .iter()
                        .map(|(id, label)| ModelOption {
                            id: id.to_string(),
                            label: label.to_string(),
                        })
                        .collect()
                })
                .unwrap_or_default()
        })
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

    #[test]
    fn each_cli_gets_its_own_permission_flag() {
        let mode = |permission_mode: &str| ProviderSettings {
            permission_mode: permission_mode.into(),
            ..Default::default()
        };
        assert_eq!(
            launch_args(SessionTool::Codex, &mode("auto")),
            vec!["--approve-for-me"]
        );
        assert_eq!(
            launch_args(SessionTool::Codex, &mode("bypass")),
            vec!["--dangerously-bypass-approvals-and-sandbox"]
        );
        assert_eq!(
            launch_args(SessionTool::Codex, &mode("never")),
            vec!["-a", "never"]
        );
        assert_eq!(
            launch_args(SessionTool::Agy, &mode("auto")),
            vec!["--mode", "auto"]
        );
        assert_eq!(
            launch_args(SessionTool::Agy, &mode("skip")),
            vec!["--dangerously-skip-permissions"]
        );
    }
}
