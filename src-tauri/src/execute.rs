//! Commands the Run flow asks before and after starting a card, so every
//! situation has a known answer in the UI instead of a surprise in the
//! terminal.

use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::Serialize;
use tauri::State as TauriState;

use crate::agents::{self, CliInfo};
use crate::projects::project_health;
use crate::pty::PtyManager;
use crate::state::{self, CardRun, CliTool, RunStatus, SharedState};

/// Set once the MCP server is listening; agents can't report status
/// without it.
pub static MCP_SERVER_UP: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub async fn detect_cli_tools() -> Result<Vec<CliInfo>, String> {
    tokio::task::spawn_blocking(|| {
        [CliTool::Claude, CliTool::Codex, CliTool::Agy]
            .into_iter()
            .map(agents::detect)
            .collect()
    })
    .await
    .map_err(|error| error.to_string())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DependencyState {
    pub id: String,
    pub title: String,
    pub status: RunStatus,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunPreflight {
    pub project_id: Option<String>,
    pub project_name: Option<String>,
    pub project_path: Option<String>,
    /// The card runs in a different project than its plan.
    pub other_project_than_plan: bool,
    pub folder_exists: bool,
    pub is_git_repo: bool,
    /// Uncommitted files in the folder; None when not a git repo or git failed.
    pub dirty_files: Option<usize>,
    pub unfinished_dependencies: Vec<DependencyState>,
    /// The live terminal already running this card.
    pub running_session_id: Option<String>,
    /// Other cards running in the same folder right now.
    pub others_running_in_folder: Vec<String>,
    pub mcp_server_up: bool,
    pub default_cli: Option<CliTool>,
}

fn count_dirty_files(path: &str) -> Option<usize> {
    let out = agents::run_with_timeout(
        Command::new("git").args(["-C", path, "status", "--porcelain"]),
        Duration::from_secs(5),
    )?;
    Some(
        String::from_utf8_lossy(&out)
            .lines()
            .filter(|line| !line.trim().is_empty())
            .count(),
    )
}

#[tauri::command]
pub async fn preflight_run(
    st: TauriState<'_, SharedState>,
    manager: TauriState<'_, PtyManager>,
    plan_id: String,
    card_id: String,
) -> Result<RunPreflight, String> {
    let s = st.read().await;
    let plan = s
        .plans
        .iter()
        .find(|plan| plan.id == plan_id)
        .ok_or("Plan not found")?;
    let card = plan
        .steps
        .iter()
        .find(|card| card.id == card_id)
        .ok_or("Card not found")?;
    let project_id = card.project_id.clone().or(plan.project_id.clone());
    let project = project_id
        .as_deref()
        .and_then(|id| s.projects.iter().find(|project| project.id == id))
        .cloned();
    let unfinished_dependencies = card
        .dependencies
        .iter()
        .filter_map(|id| plan.steps.iter().find(|candidate| &candidate.id == id))
        .filter(|dependency| !dependency.run.status.is_finished())
        .map(|dependency| DependencyState {
            id: dependency.id.clone(),
            title: dependency.title.clone(),
            status: dependency.run.status,
        })
        .collect();
    let live = |session_id: &Option<String>| {
        session_id
            .as_deref()
            .is_some_and(|id| manager.live_session(id))
    };
    let running_session_id = (card.run.status == RunStatus::Running && live(&card.run.session_id))
        .then(|| card.run.session_id.clone())
        .flatten();
    let others_running_in_folder = match &project_id {
        Some(project_id) => s
            .plans
            .iter()
            .flat_map(|candidate_plan| {
                candidate_plan.steps.iter().filter(move |candidate| {
                    candidate.id != card.id
                        && candidate.run.status == RunStatus::Running
                        && live(&candidate.run.session_id)
                        && candidate
                            .project_id
                            .as_ref()
                            .or(candidate_plan.project_id.as_ref())
                            == Some(project_id)
                })
            })
            .map(|candidate| candidate.title.clone())
            .collect(),
        None => Vec::new(),
    };
    let other_project_than_plan = card.project_id.is_some() && card.project_id != plan.project_id;
    drop(s);

    let path = project.as_ref().map(|project| project.path.clone());
    let (folder_exists, is_git_repo, dirty_files) = match path.clone() {
        Some(path) => tokio::task::spawn_blocking(move || {
            let health = project_health(&path);
            let dirty = (health.is_git_repo && health.is_dir)
                .then(|| count_dirty_files(&path))
                .flatten();
            (health.is_dir, health.is_git_repo, dirty)
        })
        .await
        .map_err(|error| error.to_string())?,
        None => (false, false, None),
    };

    Ok(RunPreflight {
        project_id,
        project_name: project.as_ref().map(|project| project.name.clone()),
        project_path: path,
        other_project_than_plan,
        folder_exists,
        is_git_repo,
        dirty_files,
        unfinished_dependencies,
        running_session_id,
        others_running_in_folder,
        mcp_server_up: MCP_SERVER_UP.load(Ordering::Relaxed),
        default_cli: project.and_then(|project| project.default_cli),
    })
}

/// The user's verdict on a card: done, failed, skipped, or back to pending.
#[tauri::command]
pub async fn set_card_status(
    st: TauriState<'_, SharedState>,
    manager: TauriState<'_, PtyManager>,
    plan_id: String,
    card_id: String,
    status: RunStatus,
    summary: Option<String>,
) -> Result<(), String> {
    if status == RunStatus::Running || status == RunStatus::NeedsReview {
        return Err("Only an agent run can set this status.".to_string());
    }
    let mut s = st.write().await;
    let card = s
        .plans
        .iter_mut()
        .find(|plan| plan.id == plan_id)
        .and_then(|plan| plan.steps.iter_mut().find(|card| card.id == card_id))
        .ok_or("Card not found")?;
    if card.run.status == RunStatus::Running
        && card
            .run
            .session_id
            .as_deref()
            .is_some_and(|id| manager.live_session(id))
    {
        return Err("This card is still running. Stop its terminal first.".to_string());
    }
    if status == RunStatus::Stopped {
        return Err("Stop a run from its terminal.".to_string());
    }
    card.run = if status == RunStatus::Pending {
        // Reset: the run it had stays in the card's history.
        card.archive_run();
        CardRun::default()
    } else {
        CardRun {
            status,
            summary: summary
                .map(|text| text.trim().to_string())
                .filter(|text| !text.is_empty())
                .or(card.run.summary.take()),
            finished_at: Some(state::now_millis()),
            ..card.run.clone()
        }
    };
    state::save_state(&s);
    Ok(())
}

#[tauri::command]
pub fn mcp_server_status() -> bool {
    MCP_SERVER_UP.load(Ordering::Relaxed)
}

#[tauri::command]
pub fn live_session_count(manager: TauriState<'_, PtyManager>) -> usize {
    manager.live_count()
}

/// Opens a folder in Finder (or the platform's file manager).
pub fn reveal(path: &str) -> Result<(), String> {
    let path = Path::new(path);
    // Only plain folders: `open` would launch an app bundle or a script.
    if !path.is_dir() || path.extension().is_some_and(|ext| ext == "app") {
        return Err(format!("Not a folder: {}", path.display()));
    }
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut command = Command::new("open");
        command.arg("-R");
        command
    };
    #[cfg(target_os = "windows")]
    let mut command = Command::new("explorer");
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let mut command = Command::new("xdg-open");
    command
        .arg(path)
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn reveal_path(path: String) -> Result<(), String> {
    reveal(&path)
}

/// Opens a link printed in the terminal (for example a CLI's sign-in page)
/// in the default browser. Only http(s) URLs: anything else could launch a
/// local program.
#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    let parsed = trimmed
        .parse::<http::Uri>()
        .map_err(|_| "Not a valid link.".to_string())?;
    if !matches!(parsed.scheme_str(), Some("http") | Some("https")) || parsed.host().is_none() {
        return Err("Only http and https links can be opened.".to_string());
    }
    #[cfg(target_os = "macos")]
    let mut command = Command::new("open");
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut command = Command::new("rundll32");
        command.arg("url.dll,FileProtocolHandler");
        command
    };
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let mut command = Command::new("xdg-open");
    command
        .arg(trimmed)
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}
