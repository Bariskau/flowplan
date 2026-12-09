//! Tauri commands for projects: the folders on disk that plans belong to.
//!
//! A project's path is machine-local. It is picked here with the native
//! folder dialog (or registered by an agent through `create_plan`), never
//! received from a collaborator.

use std::collections::HashMap;
use std::path::Path;

use serde::Serialize;
use tauri::State as TauriState;
use tauri_plugin_dialog::DialogExt;

use crate::state::{self, CliTool, SharedState};

/// What the UI needs to know about a folder before it offers to run
/// anything in it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectHealth {
    pub exists: bool,
    pub is_dir: bool,
    pub is_git_repo: bool,
}

pub fn project_health(path: &str) -> ProjectHealth {
    let path = Path::new(path);
    let is_dir = path.is_dir();
    ProjectHealth {
        exists: path.exists(),
        is_dir,
        // A `.git` file (not dir) marks a worktree or submodule; both count.
        is_git_repo: is_dir && path.ancestors().any(|dir| dir.join(".git").exists()),
    }
}

/// Opens the native folder picker. Resolves to `None` when cancelled.
#[tauri::command]
pub async fn pick_project_folder(
    app: tauri::AppHandle,
    title: Option<String>,
    start_dir: Option<String>,
) -> Result<Option<String>, String> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let mut dialog = app
        .dialog()
        .file()
        .set_title(title.unwrap_or_else(|| "Choose project folder".to_string()));
    if let Some(dir) = start_dir.filter(|dir| Path::new(dir).is_dir()) {
        dialog = dialog.set_directory(dir);
    }
    dialog.pick_folder(move |picked| {
        let _ = sender.send(picked);
    });
    let picked = receiver
        .await
        .map_err(|_| "Folder dialog closed".to_string())?;
    Ok(picked
        .and_then(|path| path.into_path().ok())
        .map(|path| path.to_string_lossy().to_string()))
}

/// Registers a folder as a project (or returns the existing one).
#[tauri::command]
pub async fn add_project(
    st: TauriState<'_, SharedState>,
    path: String,
) -> Result<state::Project, String> {
    let mut s = st.write().await;
    let normalized =
        state::normalize_project_path(&path).ok_or("Choose an absolute folder path.")?;
    if !Path::new(&normalized).is_dir() {
        return Err(format!("{normalized} is not a folder."));
    }
    let id = state::find_or_create_project(&mut s.projects, &normalized)
        .ok_or("Choose an absolute folder path.")?;
    let project = s
        .projects
        .iter()
        .find(|project| project.id == id)
        .cloned()
        .ok_or("Project not found")?;
    state::save_state(&s);
    Ok(project)
}

#[tauri::command]
pub async fn rename_project(
    st: TauriState<'_, SharedState>,
    project_id: String,
    name: String,
) -> Result<(), String> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return Err("Project name can't be empty.".to_string());
    }
    let mut s = st.write().await;
    let project = s
        .projects
        .iter_mut()
        .find(|project| project.id == project_id)
        .ok_or("Project not found")?;
    project.name = name.chars().take(80).collect();
    state::save_state(&s);
    Ok(())
}

/// Points a project at a new folder, e.g. after the user moved it. Plans
/// keep their project id, so they follow along.
#[tauri::command]
pub async fn relink_project(
    st: TauriState<'_, SharedState>,
    project_id: String,
    path: String,
) -> Result<state::Project, String> {
    let normalized =
        state::normalize_project_path(&path).ok_or("Choose an absolute folder path.")?;
    if !Path::new(&normalized).is_dir() {
        return Err(format!("{normalized} is not a folder."));
    }
    let mut s = st.write().await;
    if let Some(other) = s
        .projects
        .iter()
        .find(|project| project.path == normalized && project.id != project_id)
    {
        return Err(format!(
            "{normalized} is already the project \"{}\". Move its plans there instead.",
            other.name
        ));
    }
    let project = s
        .projects
        .iter_mut()
        .find(|project| project.id == project_id)
        .ok_or("Project not found")?;
    project.path = normalized;
    let project = project.clone();
    state::save_state(&s);
    Ok(project)
}

/// Forgets a project. Its plans are kept and become unassigned; nothing on
/// disk is touched.
#[tauri::command]
pub async fn remove_project(
    st: TauriState<'_, SharedState>,
    project_id: String,
) -> Result<(), String> {
    let mut s = st.write().await;
    let before = s.projects.len();
    s.projects.retain(|project| project.id != project_id);
    if s.projects.len() == before {
        return Err("Project not found".to_string());
    }
    for plan in &mut s.plans {
        if plan.project_id.as_deref() == Some(project_id.as_str()) {
            plan.project_id = None;
        }
        for card in &mut plan.steps {
            if card.project_id.as_deref() == Some(project_id.as_str()) {
                card.project_id = None;
            }
        }
    }
    state::save_state(&s);
    Ok(())
}

#[tauri::command]
pub async fn set_project_default_cli(
    st: TauriState<'_, SharedState>,
    project_id: String,
    cli: Option<CliTool>,
) -> Result<(), String> {
    let mut s = st.write().await;
    let project = s
        .projects
        .iter_mut()
        .find(|project| project.id == project_id)
        .ok_or("Project not found")?;
    project.default_cli = cli;
    state::save_state(&s);
    Ok(())
}

#[tauri::command]
pub async fn touch_project(
    st: TauriState<'_, SharedState>,
    project_id: String,
) -> Result<(), String> {
    let mut s = st.write().await;
    if let Some(project) = s
        .projects
        .iter_mut()
        .find(|project| project.id == project_id)
    {
        project.last_opened_at = state::now_millis();
        state::save_state(&s);
    }
    Ok(())
}

/// Moves a plan to another project (`None` = unassigned). Cards that named
/// the new project explicitly no longer need to.
#[tauri::command]
pub async fn set_plan_project(
    st: TauriState<'_, SharedState>,
    plan_id: String,
    project_id: Option<String>,
) -> Result<(), String> {
    let mut s = st.write().await;
    let project_id = project_id.filter(|id| !id.is_empty());
    if let Some(id) = &project_id {
        if !s.projects.iter().any(|project| &project.id == id) {
            return Err("Project not found".to_string());
        }
    }
    let plan = s
        .plans
        .iter_mut()
        .find(|plan| plan.id == plan_id)
        .ok_or("Plan not found")?;
    plan.project_id = project_id.clone();
    for card in &mut plan.steps {
        if card.project_id.is_some() && card.project_id == project_id {
            card.project_id = None;
        }
    }
    state::save_state(&s);
    Ok(())
}

/// Folder health for every project, keyed by project id.
#[tauri::command]
pub async fn check_projects(
    st: TauriState<'_, SharedState>,
) -> Result<HashMap<String, ProjectHealth>, String> {
    let paths: Vec<(String, String)> = st
        .read()
        .await
        .projects
        .iter()
        .map(|project| (project.id.clone(), project.path.clone()))
        .collect();
    tokio::task::spawn_blocking(move || {
        paths
            .into_iter()
            .map(|(id, path)| (id, project_health(&path)))
            .collect()
    })
    .await
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn reveal_project(
    st: TauriState<'_, SharedState>,
    project_id: String,
) -> Result<(), String> {
    let path =
        state::project_path(&*st.read().await, Some(&project_id)).ok_or("Project not found")?;
    if !Path::new(&path).is_dir() {
        return Err(format!("Folder not found: {path}"));
    }
    #[cfg(target_os = "macos")]
    let opener = "open";
    #[cfg(target_os = "windows")]
    let opener = "explorer";
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let opener = "xdg-open";
    std::process::Command::new(opener)
        .arg(&path)
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn health_reports_missing_and_git_folders() {
        let missing = project_health("/definitely/not/here");
        assert!(!missing.exists && !missing.is_dir && !missing.is_git_repo);

        let dir = std::env::temp_dir().join(format!("flowplan-health-{}", state::gen_id("t")));
        std::fs::create_dir_all(dir.join("nested")).unwrap();
        assert!(!project_health(&dir.to_string_lossy()).is_git_repo);
        std::fs::create_dir_all(dir.join(".git")).unwrap();
        let nested = project_health(&dir.join("nested").to_string_lossy());
        assert!(nested.is_dir && nested.is_git_repo);
        let _ = std::fs::remove_dir_all(dir);
    }
}
