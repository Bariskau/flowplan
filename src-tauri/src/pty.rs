//! Terminal sessions shown in FlowPlan's terminal panel.
//!
//! Each session is a pseudo-terminal running a shell or a coding agent in a
//! project folder. Output goes to the webview over a Tauri channel as raw
//! bytes, and the last 512 KiB are kept so a closed panel or a reloaded
//! window can show the screen again.

use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{Emitter, Manager, State as TauriState};

use crate::agents::{self, CardRunRequest, SessionTool};
use crate::runs::{self, RunContext};
use crate::state::{self, CardRun, RunStatus, SharedState};

const SCROLLBACK_BYTES: usize = 512 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub id: String,
    pub tool: SessionTool,
    pub title: String,
    pub cwd: String,
    pub project_id: Option<String>,
    pub plan_id: Option<String>,
    pub card_id: Option<String>,
    pub started_at: u64,
    /// Exit code once the process has ended (-1 when killed by a signal).
    pub exit_code: Option<i32>,
}

struct Session {
    info: Mutex<SessionInfo>,
    writer: Mutex<Box<dyn Write + Send>>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    scrollback: Mutex<VecDeque<u8>>,
    subscribers: Mutex<Vec<Channel<InvokeResponseBody>>>,
    token: Option<String>,
}

#[derive(Default)]
pub struct PtyManager {
    sessions: Mutex<HashMap<String, Arc<Session>>>,
    /// Plans whose chat is being started, so a second request is refused
    /// before the first one has registered its session.
    starting_chats: Mutex<std::collections::HashSet<String>>,
}

/// Releases a plan's chat reservation however pty_spawn returns.
struct ChatReservation<'a> {
    manager: &'a PtyManager,
    plan_id: String,
}

impl Drop for ChatReservation<'_> {
    fn drop(&mut self) {
        lock(&self.manager.starting_chats).remove(&self.plan_id);
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl PtyManager {
    fn get(&self, id: &str) -> Result<Arc<Session>, String> {
        lock(&self.sessions)
            .get(id)
            .cloned()
            .ok_or_else(|| "This terminal session has ended.".to_string())
    }

    pub fn live_session(&self, id: &str) -> bool {
        lock(&self.sessions)
            .get(id)
            .is_some_and(|session| lock(&session.info).exit_code.is_none())
    }

    /// The live chat about a plan, if one is open: a plan has one chat.
    pub fn plan_chat(&self, plan_id: &str) -> Option<String> {
        lock(&self.sessions).values().find_map(|session| {
            let info = lock(&session.info);
            (info.exit_code.is_none()
                && info.card_id.is_none()
                && info.tool != SessionTool::Shell
                && info.plan_id.as_deref() == Some(plan_id))
            .then(|| info.id.clone())
        })
    }

    pub fn live_count(&self) -> usize {
        lock(&self.sessions)
            .values()
            .filter(|session| lock(&session.info).exit_code.is_none())
            .count()
    }

    /// Kills every running process. Used when the app quits.
    pub fn kill_all(&self) -> Vec<SessionInfo> {
        let sessions: Vec<Arc<Session>> = lock(&self.sessions).values().cloned().collect();
        let mut killed = Vec::new();
        for session in sessions {
            let info = lock(&session.info).clone();
            if info.exit_code.is_none() {
                let _ = lock(&session.killer).kill();
                killed.push(info);
            }
            if let Some(token) = &session.token {
                runs::revoke(token);
            }
        }
        killed
    }
}

fn sessions_dir() -> PathBuf {
    std::env::temp_dir().join("flowplan-sessions")
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExitEvent {
    pub session_id: String,
    pub exit_code: i32,
    pub card_id: Option<String>,
    pub card_status: Option<RunStatus>,
}

/// Starts a terminal. With `card_id`, the session runs that card: the agent
/// gets the card brief and a session token, and the card is marked running.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn pty_spawn(
    app: tauri::AppHandle,
    st: TauriState<'_, SharedState>,
    manager: TauriState<'_, PtyManager>,
    tool: SessionTool,
    project_id: Option<String>,
    plan_id: Option<String>,
    card_id: Option<String>,
    // A plan chat's opening message, typed by the user in FlowPlan.
    message: Option<String>,
    cols: u16,
    rows: u16,
    on_data: Channel<InvokeResponseBody>,
) -> Result<SessionInfo, String> {
    let session_id = state::gen_id("term");
    let mut guard = st.write().await;
    let s = &mut *guard;

    // Resolve where to run and what the agent should do.
    let card_target = match (&plan_id, &card_id) {
        (Some(plan_id), Some(card_id)) => {
            let plan = s
                .plans
                .iter()
                .find(|plan| &plan.id == plan_id)
                .ok_or("Plan not found")?;
            let card = plan
                .steps
                .iter()
                .find(|card| &card.id == card_id)
                .ok_or("Card not found")?;
            if card.run.status == RunStatus::Running {
                if let Some(existing) = card.run.session_id.as_deref() {
                    if manager.get(existing).is_ok() {
                        return Err("This card is already running.".to_string());
                    }
                }
            }
            if tool == SessionTool::Shell {
                return Err("Choose an agent to run a card.".to_string());
            }
            let project = card.project_id.as_deref().or(plan.project_id.as_deref());
            Some((plan.clone(), card.clone(), project.map(str::to_string)))
        }
        _ => None,
    };
    // A plan chat: an agent session about one plan, started empty.
    let chat_plan = match (&plan_id, &card_id) {
        (Some(plan_id), None) if tool != SessionTool::Shell => Some(
            s.plans
                .iter()
                .find(|plan| &plan.id == plan_id)
                .ok_or("Plan not found")?
                .clone(),
        ),
        _ => None,
    };
    // One chat per plan: a live one, or one still starting, refuses another.
    let _reservation = match &chat_plan {
        Some(plan) => {
            if manager.plan_chat(&plan.id).is_some()
                || !lock(&manager.starting_chats).insert(plan.id.clone())
            {
                return Err("This plan already has a chat.".to_string());
            }
            Some(ChatReservation {
                manager: &manager,
                plan_id: plan.id.clone(),
            })
        }
        None => None,
    };
    let project_id = card_target
        .as_ref()
        .map(|(_, _, project)| project.clone())
        .or_else(|| {
            chat_plan
                .as_ref()
                .map(|plan| project_id.clone().or(plan.project_id.clone()))
        })
        .unwrap_or(project_id);
    // A plain terminal without a project opens in the home folder; an agent
    // always needs one.
    let cwd = match state::project_path(s, project_id.as_deref()) {
        Some(path) => path,
        None if card_target.is_none() && project_id.is_none() => dirs::home_dir()
            .map(|home| home.to_string_lossy().to_string())
            .ok_or("Choose a project folder first.")?,
        None => return Err("Choose a project folder first.".to_string()),
    };
    if !Path::new(&cwd).is_dir() {
        return Err(format!("Folder not found: {cwd}"));
    }

    // A project chat: an agent in a project with no plan yet. It plans the
    // work, and FlowPlan links it to the plan it creates (pty_bind_plan).
    let project_chat = card_target.is_none()
        && chat_plan.is_none()
        && plan_id.is_none()
        && tool != SessionTool::Shell;
    // Card runs and project chats carry a token: it names the session to the MCP server.
    let token = (card_target.is_some() || project_chat).then(runs::new_token);
    let chat_message = message
        .map(|text| {
            text.chars()
                .filter(|c| *c == '\n' || !c.is_control())
                .collect::<String>()
        })
        .filter(|text| !text.trim().is_empty() && (chat_plan.is_some() || project_chat));
    let message = card_target
        .as_ref()
        .map(|(plan, card, _)| agents::first_message(s, plan, card, &cwd));
    let chat_guide = match &chat_plan {
        Some(plan) => Some(agents::chat_guide(plan, &cwd)),
        None if project_chat => Some(agents::project_chat_guide(&cwd)),
        None => None,
    };
    let launch = agents::build_launch(
        tool,
        match (&token, &message, &chat_guide) {
            (Some(token), Some(message), _) => Some(CardRunRequest {
                token: Some(token),
                message: Some(message),
                guide: agents::EXECUTE_GUIDE,
                session_dir: sessions_dir().join(&session_id),
            }),
            (_, _, Some(guide)) => Some(CardRunRequest {
                token: if project_chat { token.as_deref() } else { None },
                message: chat_message.as_deref(),
                guide,
                session_dir: sessions_dir().join(&session_id),
            }),
            _ => None,
        },
    )?;

    let pty = native_pty_system()
        .openpty(PtySize {
            rows: rows.max(5),
            cols: cols.max(20),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|error| format!("Could not open a terminal: {error}"))?;
    let mut command = CommandBuilder::new(&launch.program);
    command.args(&launch.args);
    command.cwd(&cwd);
    command.env("PATH", agents::login_path());
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command.env("FLOWPLAN", "1");
    for (key, value) in &launch.env {
        command.env(key, value);
    }
    if let Some((plan, card, _)) = &card_target {
        command.env("FLOWPLAN_PLAN_ID", &plan.id);
        command.env("FLOWPLAN_CARD_ID", &card.id);
    }
    let mut child = pty
        .slave
        .spawn_command(command)
        .map_err(|error| format!("Could not start {}: {error}", tool.label()))?;
    drop(pty.slave);
    let killer = child.clone_killer();
    let mut reader = pty
        .master
        .try_clone_reader()
        .map_err(|error| error.to_string())?;
    let writer = pty
        .master
        .take_writer()
        .map_err(|error| error.to_string())?;

    let title = match (&card_target, &chat_plan) {
        (Some((_, card, _)), _) => card.title.clone(),
        (None, Some(plan)) => plan.title.clone(),
        (None, None) => Path::new(&cwd)
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_else(|| cwd.clone()),
    };
    let info = SessionInfo {
        id: session_id.clone(),
        tool,
        title,
        cwd: cwd.clone(),
        project_id: project_id.clone(),
        plan_id: card_target
            .as_ref()
            .map(|(plan, _, _)| plan.id.clone())
            .or_else(|| chat_plan.as_ref().map(|plan| plan.id.clone())),
        card_id: card_target.as_ref().map(|(_, card, _)| card.id.clone()),
        started_at: state::now_millis(),
        exit_code: None,
    };

    if project_chat {
        if let Some(token) = &token {
            runs::register_chat(token, &session_id);
        }
    }

    // Mark the card running and hand the token to the MCP server.
    if let (Some((plan, card, _)), Some(token), Some(cli)) = (&card_target, &token, tool.cli()) {
        runs::register(
            token,
            RunContext {
                session_id: session_id.clone(),
                plan_id: plan.id.clone(),
                card_id: card.id.clone(),
            },
        );
        if let Some(stored) = s
            .plans
            .iter_mut()
            .find(|candidate| candidate.id == plan.id)
            .and_then(|plan| {
                plan.steps
                    .iter_mut()
                    .find(|candidate| candidate.id == card.id)
            })
        {
            stored.archive_run();
            stored.run = CardRun {
                status: RunStatus::Running,
                summary: None,
                started_at: Some(state::now_millis()),
                finished_at: None,
                tool: Some(cli),
                session_id: Some(session_id.clone()),
                exit_code: None,
            };
        }
        state::save_state(s);
    }
    drop(guard);

    let session = Arc::new(Session {
        info: Mutex::new(info.clone()),
        writer: Mutex::new(writer),
        master: Mutex::new(pty.master),
        killer: Mutex::new(killer),
        scrollback: Mutex::new(VecDeque::new()),
        subscribers: Mutex::new(vec![on_data]),
        token: token.clone(),
    });
    lock(&manager.sessions).insert(session_id.clone(), session.clone());

    // Output pump.
    let pump = session.clone();
    std::thread::spawn(move || {
        let mut buffer = [0u8; 16 * 1024];
        loop {
            match reader.read(&mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(read) => {
                    let chunk = &buffer[..read];
                    {
                        let mut scrollback = lock(&pump.scrollback);
                        scrollback.extend(chunk);
                        let overflow = scrollback.len().saturating_sub(SCROLLBACK_BYTES);
                        scrollback.drain(..overflow);
                    }
                    lock(&pump.subscribers).retain(|channel| {
                        channel
                            .send(InvokeResponseBody::Raw(chunk.to_vec()))
                            .is_ok()
                    });
                }
            }
        }
    });

    // Exit watcher: settle the card and tell the UI.
    let watched = session.clone();
    let temp_dir = launch.temp_dir.clone();
    let app_handle = app.clone();
    std::thread::spawn(move || {
        let exit_code = child
            .wait()
            .map(|status| status.exit_code() as i32)
            .unwrap_or(-1);
        let info = {
            let mut info = lock(&watched.info);
            info.exit_code = Some(exit_code);
            info.clone()
        };
        if let Some(token) = &watched.token {
            runs::revoke(token);
        }
        if let Some(dir) = temp_dir {
            let _ = std::fs::remove_dir_all(dir);
        }
        let shared = app_handle.state::<SharedState>().inner().clone();
        tauri::async_runtime::spawn(async move {
            let card_status = settle_card_after_exit(&shared, &info, exit_code).await;
            let _ = app_handle.emit(
                "pty-exit",
                ExitEvent {
                    session_id: info.id.clone(),
                    exit_code,
                    card_id: info.card_id.clone(),
                    card_status,
                },
            );
        });
    });

    Ok(info)
}

/// A card whose terminal ended while it was still `running` was never
/// completed by the agent: the user has to decide what happened.
async fn settle_card_after_exit(
    shared: &SharedState,
    info: &SessionInfo,
    exit_code: i32,
) -> Option<RunStatus> {
    let (Some(plan_id), Some(card_id)) = (&info.plan_id, &info.card_id) else {
        return None;
    };
    let mut s = shared.write().await;
    let card = s
        .plans
        .iter_mut()
        .find(|plan| &plan.id == plan_id)?
        .steps
        .iter_mut()
        .find(|card| &card.id == card_id)?;
    if card.run.session_id.as_deref() != Some(info.id.as_str()) {
        return Some(card.run.status);
    }
    card.run.exit_code = Some(exit_code);
    card.run.session_id = None;
    if card.run.status == RunStatus::Running {
        card.run.status = if exit_code == 0 {
            RunStatus::NeedsReview
        } else {
            RunStatus::Failed
        };
        card.run.finished_at = Some(state::now_millis());
        if card.run.summary.is_none() {
            card.run.summary = Some(if exit_code == 0 {
                "The agent exited without reporting a result. Check its changes, then mark the card done or run it again.".to_string()
            } else {
                format!("The agent exited with code {exit_code} before finishing. Its terminal output shows why.")
            });
        }
    }
    let status = card.run.status;
    state::save_state(&s);
    Some(status)
}

/// Re-attaches a channel to a running or finished session and replays its
/// scrollback first.
#[tauri::command]
pub fn pty_attach(
    manager: TauriState<'_, PtyManager>,
    session_id: String,
    on_data: Channel<InvokeResponseBody>,
) -> Result<SessionInfo, String> {
    let session = manager.get(&session_id)?;
    let scrollback = lock(&session.scrollback);
    let replay: Vec<u8> = scrollback.iter().copied().collect();
    if !replay.is_empty() {
        on_data
            .send(InvokeResponseBody::Raw(replay))
            .map_err(|error| error.to_string())?;
    }
    lock(&session.subscribers).push(on_data);
    drop(scrollback);
    let info = lock(&session.info).clone();
    Ok(info)
}

#[tauri::command]
pub fn pty_write(
    manager: TauriState<'_, PtyManager>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    let session = manager.get(&session_id)?;
    let mut writer = lock(&session.writer);
    writer
        .write_all(data.as_bytes())
        .and_then(|_| writer.flush())
        .map_err(|error| error.to_string())
}

/// Links a project chat to the plan it just created, so it becomes that
/// plan's chat. A session already about a plan, or a card run, is left as is.
#[tauri::command]
pub fn pty_bind_plan(
    manager: TauriState<'_, PtyManager>,
    session_id: String,
    plan_id: String,
    title: String,
) -> Result<SessionInfo, String> {
    if manager.plan_chat(&plan_id).is_some() {
        return Err("This plan already has a chat.".to_string());
    }
    let session = manager.get(&session_id)?;
    let mut info = lock(&session.info);
    if info.tool == SessionTool::Shell || info.card_id.is_some() || info.plan_id.is_some() {
        return Err("Only a chat without a plan can be linked to one.".to_string());
    }
    info.plan_id = Some(plan_id);
    info.title = title;
    Ok(info.clone())
}

#[tauri::command]
pub fn pty_resize(
    manager: TauriState<'_, PtyManager>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let session = manager.get(&session_id)?;
    let master = lock(&session.master);
    master
        .resize(PtySize {
            rows: rows.max(2),
            cols: cols.max(2),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|error| error.to_string())
}

/// Stops the process. A card it was running goes back to `pending`.
#[tauri::command]
pub async fn pty_kill(
    st: TauriState<'_, SharedState>,
    manager: TauriState<'_, PtyManager>,
    session_id: String,
) -> Result<(), String> {
    let session = manager.get(&session_id)?;
    let info = lock(&session.info).clone();
    if info.exit_code.is_none() {
        reset_running_card(&st, &info).await;
        let _ = lock(&session.killer).kill();
    }
    Ok(())
}

async fn reset_running_card(shared: &SharedState, info: &SessionInfo) {
    let (Some(plan_id), Some(card_id)) = (&info.plan_id, &info.card_id) else {
        return;
    };
    let mut s = shared.write().await;
    let Some(card) = s
        .plans
        .iter_mut()
        .find(|plan| &plan.id == plan_id)
        .and_then(|plan| plan.steps.iter_mut().find(|card| &card.id == card_id))
    else {
        return;
    };
    if card.run.status == RunStatus::Running && card.run.session_id.as_deref() == Some(&info.id) {
        card.run.status = RunStatus::Stopped;
        card.run.finished_at = Some(state::now_millis());
        card.run
            .summary
            .get_or_insert_with(|| "Stopped from FlowPlan.".to_string());
        card.archive_run();
        state::save_state(&s);
    }
}

/// Forgets a finished session (closing its tab). Running sessions must be
/// killed first.
#[tauri::command]
pub fn pty_close(manager: TauriState<'_, PtyManager>, session_id: String) -> Result<(), String> {
    let session = manager.get(&session_id)?;
    if lock(&session.info).exit_code.is_none() {
        return Err("Stop the process before closing its tab.".to_string());
    }
    lock(&manager.sessions).remove(&session_id);
    Ok(())
}

#[tauri::command]
pub fn pty_list(manager: TauriState<'_, PtyManager>) -> Vec<SessionInfo> {
    let mut list: Vec<SessionInfo> = lock(&manager.sessions)
        .values()
        .map(|session| lock(&session.info).clone())
        .collect();
    list.sort_by_key(|info| info.started_at);
    list
}

/// Called after the user confirmed quitting with sessions running.
#[tauri::command]
pub async fn quit_app(
    app: tauri::AppHandle,
    st: TauriState<'_, SharedState>,
    manager: TauriState<'_, PtyManager>,
) -> Result<(), String> {
    for info in manager.kill_all() {
        reset_running_card(&st, &info).await;
    }
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_shell_session_echoes_and_reports_its_exit() {
        let pty = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let mut command = CommandBuilder::new("/bin/sh");
        command.args(["-c", "printf flowplan-ok; exit 3"]);
        let mut reader = pty.master.try_clone_reader().unwrap();
        // Read concurrently, like the app's output pump: a pty may drop
        // output nobody has read once the process exits.
        let (sender, receiver) = std::sync::mpsc::channel::<String>();
        std::thread::spawn(move || {
            let mut buffer = [0u8; 1024];
            while let Ok(read) = reader.read(&mut buffer) {
                if read == 0
                    || sender
                        .send(String::from_utf8_lossy(&buffer[..read]).to_string())
                        .is_err()
                {
                    break;
                }
            }
        });
        let mut child = pty.slave.spawn_command(command).unwrap();
        drop(pty.slave);
        let mut out = String::new();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !out.contains("flowplan-ok") && std::time::Instant::now() < deadline {
            if let Ok(chunk) = receiver.recv_timeout(std::time::Duration::from_millis(200)) {
                out.push_str(&chunk);
            }
        }
        assert_eq!(child.wait().unwrap().exit_code(), 3);
        assert!(out.contains("flowplan-ok"));
    }
}
