use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::RwLock;

pub type SharedState = Arc<RwLock<AppState>>;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Position {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AppState {
    /// Folders on disk that plans belong to, like projects in Claude Code.
    #[serde(default)]
    pub projects: Vec<Project>,
    #[serde(default)]
    pub plans: Vec<Plan>,
    #[serde(default)]
    pub feedbacks: Vec<Feedback>,
    #[serde(default)]
    pub positions: HashMap<String, HashMap<String, Position>>,
}

/// The coding agent CLIs FlowPlan can run a card with.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum CliTool {
    Claude,
    Codex,
    Agy,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    /// Absolute folder path. Machine-local: it is never taken from a peer.
    pub path: String,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub last_opened_at: u64,
    #[serde(default)]
    pub default_cli: Option<CliTool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub icon: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub steps: Vec<Card>,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub pinned: bool,
    /// The project the plan belongs to; `None` shows it under "Unassigned".
    #[serde(default)]
    pub project_id: Option<String>,
    /// The FlowPlan chat session that created it, so the app links that
    /// chat (and no other) to the plan. Not kept across restarts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_by: Option<String>,
}

/// One located edit inside a file.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Hunk {
    /// A line that identifies where the edit goes, such as a function
    /// signature. Used when `before` is not given.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<String>,
    /// 1-based line where the edit starts in the current file, if known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_line: Option<u32>,
    /// The exact current text being replaced. With it, FlowPlan can show a
    /// real diff against the file on disk.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub before: Option<String>,
    /// The new text.
    #[serde(default)]
    pub after: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// A proposed change to one file, at whatever detail the agent has:
/// a sentence (intent), snippets, before/after hunks (diff), or the whole
/// file (full). The detail level is derived, never stored.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    /// Whole proposed file. Empty when the change is described by hunks or
    /// only by its summary.
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub language: String,
    #[serde(default = "default_change_type")]
    pub change_type: String,
    /// One sentence: what changes in this file.
    #[serde(default)]
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rationale: Option<String>,
    /// Previous path, for renames.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub old_path: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hunks: Vec<Hunk>,
    /// sha256 of the file when the change was planned, to notice drift.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_hash: Option<String>,
}

fn default_change_type() -> String {
    "edit".to_string()
}

impl Default for FileChange {
    fn default() -> Self {
        Self {
            content: String::new(),
            language: String::new(),
            change_type: default_change_type(),
            summary: String::new(),
            rationale: None,
            old_path: None,
            hunks: Vec::new(),
            base_hash: None,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ChangeLevel {
    Intent,
    Snippet,
    Diff,
    Full,
}

impl FileChange {
    pub fn level(&self) -> ChangeLevel {
        if !self.content.is_empty() || self.change_type == "delete" {
            ChangeLevel::Full
        } else if !self.hunks.is_empty() && self.hunks.iter().all(|hunk| hunk.before.is_some()) {
            ChangeLevel::Diff
        } else if !self.hunks.is_empty() {
            ChangeLevel::Snippet
        } else {
            ChangeLevel::Intent
        }
    }
}

/// Maps the many words agents use for a change to the four FlowPlan knows.
pub fn normalize_change_type(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "create" | "created" | "add" | "added" | "new" => "create",
        "delete" | "deleted" | "remove" | "removed" => "delete",
        "rename" | "renamed" | "move" | "moved" => "rename",
        _ => "edit",
    }
    .to_string()
}

/// How one card leans on another.
#[derive(
    Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq, schemars::JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum DependencyKind {
    /// Needs the other card's result: it waits until that card is finished.
    #[default]
    Blocks,
    /// Reads what the other card learned, but can start without it.
    Informs,
    /// Changes the same file, so the two run one after the other.
    SameFile,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DependencyNote {
    #[serde(default)]
    pub kind: DependencyKind,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(rename = "type")]
    pub card_type: CardType,
    /// Set only when the card works in a different project than its plan
    /// (multi-repo plans); `None` means "the plan's project".
    #[serde(default)]
    pub project_id: Option<String>,
    /// Pre-project free-text folder. Read from old files, then migrated into
    /// `project_id` by `migrate_legacy_repos`; never written back.
    #[serde(default, rename = "repo", skip_serializing)]
    pub legacy_repo: String,
    #[serde(default)]
    pub files: Vec<String>,
    #[serde(default)]
    pub dependencies: Vec<String>,
    /// Why each dependency exists and how strong it is, by dependency id.
    /// A dependency without a note blocks: the old meaning of the list.
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub dependency_notes: HashMap<String, DependencyNote>,
    #[serde(default)]
    pub file_changes: HashMap<String, FileChange>,
    #[serde(default)]
    pub order: u32,
    /// Execution state. Not part of history diffs: running a card is not an
    /// edit to the plan.
    #[serde(default)]
    pub run: CardRun,
    /// Earlier runs, newest first, so the card keeps its record across
    /// "Run again" and resets. Capped at RUN_HISTORY_LIMIT.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub run_history: Vec<CardRun>,
}

pub const RUN_HISTORY_LIMIT: usize = 10;

impl Card {
    pub fn dependency_kind(&self, id: &str) -> DependencyKind {
        self.dependency_notes
            .get(id)
            .map(|note| note.kind)
            .unwrap_or_default()
    }

    /// Dependencies the card must wait for: all but the `informs` ones.
    pub fn blocking_dependencies(&self) -> impl Iterator<Item = &String> {
        self.dependencies
            .iter()
            .filter(|id| self.dependency_kind(id) != DependencyKind::Informs)
    }

    /// Drops notes on dependencies the card no longer has.
    pub fn prune_dependency_notes(&mut self) {
        let dependencies = &self.dependencies;
        self.dependency_notes
            .retain(|id, _| dependencies.contains(id));
    }

    /// Moves the current run into the history before a new one replaces it.
    /// A card that never ran has nothing to keep.
    pub fn archive_run(&mut self) {
        if self.run.status == RunStatus::Pending && self.run.started_at.is_none() {
            return;
        }
        let mut old = std::mem::take(&mut self.run);
        old.session_id = None;
        self.run_history.insert(0, old);
        self.run_history.truncate(RUN_HISTORY_LIMIT);
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum RunStatus {
    #[default]
    Pending,
    Running,
    Done,
    Failed,
    Skipped,
    /// The agent exited without reporting a result; the user decides.
    NeedsReview,
    /// Stopped by the user. Only kept in a card's run history: the card
    /// itself goes back to pending.
    Stopped,
}

impl RunStatus {
    pub fn is_finished(self) -> bool {
        matches!(self, RunStatus::Done | RunStatus::Skipped)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct CardRun {
    #[serde(default)]
    pub status: RunStatus,
    /// What the agent reported in complete_card (or why it failed).
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub started_at: Option<u64>,
    #[serde(default)]
    pub finished_at: Option<u64>,
    #[serde(default)]
    pub tool: Option<CliTool>,
    /// The terminal session running the card, while it runs.
    #[serde(default)]
    pub session_id: Option<String>,
    /// Exit code of the last terminal session, if it ended.
    #[serde(default)]
    pub exit_code: Option<i32>,
}

/// Cards left `running` by a previous app run have no terminal any more.
fn run_stamp(run: &CardRun) -> u64 {
    run.finished_at.max(run.started_at).unwrap_or(0)
}

/// Run status from a peer: a peer's terminal session means nothing on this
/// machine, and a run this machine started (or settled more recently) wins.
pub fn merge_peer_runs(incoming: &mut Plan, local: &Plan) {
    for card in &mut incoming.steps {
        card.run.session_id = None;
        if let Some(mine) = local.steps.iter().find(|candidate| candidate.id == card.id) {
            if mine.run.session_id.is_some() || run_stamp(&mine.run) > run_stamp(&card.run) {
                card.run = mine.run.clone();
            }
        }
    }
}

pub fn recover_orphaned_runs(state: &mut AppState) -> bool {
    let mut changed = false;
    for card in state
        .plans
        .iter_mut()
        .flat_map(|plan| plan.steps.iter_mut())
    {
        if card.run.status == RunStatus::Running {
            card.run.status = RunStatus::NeedsReview;
            card.run.session_id = None;
            card.run.summary.get_or_insert_with(|| {
                "FlowPlan closed while this card was running. Check the changes, then mark it done or run it again.".to_string()
            });
            changed = true;
        }
    }
    changed
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum CardType {
    Research,
    Planning,
    Create,
    Edit,
    Test,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Feedback {
    pub id: String,
    pub card_id: String,
    #[serde(rename = "type")]
    pub feedback_type: FeedbackType,
    pub text: String,
    pub answer: Option<String>,
    pub timestamp: u64,
    #[serde(default)]
    pub read: bool,
    #[serde(default)]
    pub owner_user_id: String,
    #[serde(default)]
    pub owner_username: String,
    #[serde(default)]
    pub owner_avatar_seed: String,
    /// Closed by the user: it drops into the "resolved" list.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub resolved: bool,
    /// Typed into a live agent session when it was sent, not only saved.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub sent_to_agent: bool,
    /// The thread after the first exchange, oldest first. The person's text
    /// opens it and `answer` holds the agent's first answer.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub replies: Vec<FeedbackReply>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ReplyAuthor {
    User,
    Agent,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FeedbackReply {
    pub author: ReplyAuthor,
    pub text: String,
    pub timestamp: u64,
}

pub const FEEDBACK_REPLY_LIMIT: usize = 4000;

impl Feedback {
    /// The person spoke last, so the agent owes an answer.
    pub fn awaits_agent(&self) -> bool {
        match self.replies.last() {
            Some(reply) => reply.author == ReplyAuthor::User,
            None => self.answer.is_none(),
        }
    }

    /// The agent's answer: the first one fills `answer`, later ones join
    /// the thread.
    pub fn add_agent_answer(&mut self, text: String) {
        let text: String = text.trim().chars().take(FEEDBACK_REPLY_LIMIT).collect();
        if self.answer.is_none() && self.replies.is_empty() {
            self.answer = Some(text);
        } else {
            self.replies.push(FeedbackReply {
                author: ReplyAuthor::Agent,
                text,
                timestamp: now_millis(),
            });
        }
        self.read = true;
    }

    /// The person follows up: the item is open again and waits for the agent.
    pub fn add_user_reply(&mut self, text: String) {
        self.replies.push(FeedbackReply {
            author: ReplyAuthor::User,
            text: text.trim().chars().take(FEEDBACK_REPLY_LIMIT).collect(),
            timestamp: now_millis(),
        });
        self.read = false;
        self.resolved = false;
        self.sent_to_agent = false;
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum FeedbackType {
    Question,
    Directive,
    Issue,
}

pub(crate) fn state_dir() -> PathBuf {
    // FLOWPLAN_STATE_DIR lets tests (and power users) keep state elsewhere.
    if let Some(dir) = std::env::var_os("FLOWPLAN_STATE_DIR") {
        return PathBuf::from(dir);
    }
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".plan-visual-planner")
}

fn state_file() -> PathBuf {
    state_dir().join("state.json")
}

/// Ids are used in file names (history) and come from agents and peers, so they
/// must never contain path separators or other surprising characters.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

static STARTUP_WARNING: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// A warning produced while loading state (e.g. a corrupt state file that was
/// set aside). Returned once, so the UI can show it on startup.
pub fn take_startup_warning() -> Option<String> {
    STARTUP_WARNING.lock().ok().and_then(|mut w| w.take())
}

pub fn set_startup_warning(message: String) {
    eprintln!("[flowplan] {message}");
    if let Ok(mut w) = STARTUP_WARNING.lock() {
        *w = Some(match w.take() {
            Some(previous) => format!("{previous}\n\n{message}"),
            None => message,
        });
    }
}

/// Moves an unreadable file aside so the next save cannot overwrite it.
fn quarantine_corrupt_file(path: &std::path::Path, error: &str) {
    let backup = path.with_extension(format!("json.corrupt-{}", now_millis()));
    match std::fs::rename(path, &backup) {
        Ok(()) => set_startup_warning(format!(
            "FlowPlan could not read {} ({error}). The file was kept as {} and FlowPlan started with an empty state.",
            path.display(),
            backup.display()
        )),
        Err(rename_error) => set_startup_warning(format!(
            "FlowPlan could not read {} ({error}) and could not back it up ({rename_error}).",
            path.display()
        )),
    }
}

/// Older files used free-form change types ("modify", "added"...).
fn normalize_file_changes(state: &mut AppState) -> bool {
    let mut changed = false;
    for change in state
        .plans
        .iter_mut()
        .flat_map(|plan| plan.steps.iter_mut())
        .flat_map(|card| card.file_changes.values_mut())
    {
        let normalized = normalize_change_type(&change.change_type);
        if normalized != change.change_type {
            change.change_type = normalized;
            changed = true;
        }
    }
    changed
}

pub fn load_state() -> AppState {
    let path = state_file();
    let mut state = load_state_from(&path);
    let normalized = normalize_file_changes(&mut state);
    if recover_orphaned_runs(&mut state) | normalized {
        save_state_to(&state, &path);
    }
    state
}

/// Turns user or agent input into a canonical absolute folder path: trims,
/// expands `~`, resolves `.`/`..` and symlinks when the folder exists, and
/// drops trailing slashes. Relative paths are rejected.
pub fn normalize_project_path(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let expanded = if trimmed == "~" || trimmed.starts_with("~/") {
        dirs::home_dir()?.join(trimmed.trim_start_matches('~').trim_start_matches('/'))
    } else {
        PathBuf::from(trimmed)
    };
    if !expanded.is_absolute() {
        return None;
    }
    let resolved = std::fs::canonicalize(&expanded).unwrap_or(expanded);
    let text = resolved.to_string_lossy().to_string();
    let text = text.trim_end_matches('/');
    Some(if text.is_empty() {
        "/".to_string()
    } else {
        text.to_string()
    })
}

fn project_name_for(path: &str) -> String {
    std::path::Path::new(path)
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| path.to_string())
}

/// Returns the id of the project at `path`, creating it if needed.
pub fn find_or_create_project(projects: &mut Vec<Project>, raw_path: &str) -> Option<String> {
    let path = normalize_project_path(raw_path)?;
    if let Some(project) = projects.iter().find(|project| project.path == path) {
        return Some(project.id.clone());
    }
    let project = Project {
        id: gen_id("project"),
        name: project_name_for(&path),
        path,
        created_at: now_millis(),
        last_opened_at: 0,
        default_cli: None,
    };
    let id = project.id.clone();
    projects.push(project);
    Some(id)
}

/// The project a card should store for `raw_path`: `None` when it is the
/// plan's own project (or the path is empty), so only real exceptions are kept.
pub fn card_project_for_path(
    projects: &mut Vec<Project>,
    plan_project_id: Option<&str>,
    raw_path: &str,
) -> Option<String> {
    let project_id = find_or_create_project(projects, raw_path)?;
    (Some(project_id.as_str()) != plan_project_id).then_some(project_id)
}

pub fn project_path(state: &AppState, project_id: Option<&str>) -> Option<String> {
    let project_id = project_id?;
    state
        .projects
        .iter()
        .find(|project| project.id == project_id)
        .map(|project| project.path.clone())
}

/// One-time upgrade of pre-project state: every distinct `repo` folder on the
/// cards becomes a Project, each plan takes its most common folder, and a card
/// keeps an explicit project only when it differs from its plan's.
/// Returns whether anything changed.
pub fn migrate_legacy_repos(state: &mut AppState) -> bool {
    // Agents sometimes wrote just a folder name ("api"). Resolve those to an
    // absolute folder with that name seen elsewhere; drop them otherwise
    // (the pre-migration backup keeps the original text).
    let absolute: Vec<String> = state
        .plans
        .iter()
        .flat_map(|plan| plan.steps.iter())
        .filter_map(|card| normalize_project_path(&card.legacy_repo))
        .chain(state.projects.iter().map(|project| project.path.clone()))
        .collect();
    let resolve = |raw: &str| -> String {
        let raw = raw.trim();
        if raw.is_empty() || normalize_project_path(raw).is_some() {
            return raw.to_string();
        }
        let name = raw.trim_end_matches('/');
        absolute
            .iter()
            .find(|path| project_name_for(path) == name)
            .cloned()
            .unwrap_or_default()
    };
    let mut changed = false;
    for plan_index in 0..state.plans.len() {
        if state.plans[plan_index]
            .steps
            .iter()
            .any(|card| !card.legacy_repo.trim().is_empty())
        {
            changed = true;
        }
        let repos: Vec<String> = state.plans[plan_index]
            .steps
            .iter()
            .map(|card| resolve(&card.legacy_repo))
            .collect();
        if repos.iter().all(|repo| repo.is_empty()) {
            for card in &mut state.plans[plan_index].steps {
                card.legacy_repo.clear();
            }
            continue;
        }

        let mut counts: Vec<(String, usize)> = Vec::new();
        for repo in repos.iter().filter(|repo| !repo.is_empty()) {
            let key = normalize_project_path(repo).unwrap_or_else(|| repo.clone());
            match counts.iter_mut().find(|(path, _)| *path == key) {
                Some((_, count)) => *count += 1,
                None => counts.push((key, 1)),
            }
        }
        // Most common folder wins; ties go to the one seen first.
        let mut plan_project = None;
        let mut best = 0;
        for (path, count) in &counts {
            if *count > best {
                best = *count;
                plan_project = Some(path.clone());
            }
        }
        let plan_project_id = match (&state.plans[plan_index].project_id, plan_project) {
            (Some(existing), _) => Some(existing.clone()),
            (None, Some(path)) => find_or_create_project(&mut state.projects, &path),
            (None, None) => None,
        };
        state.plans[plan_index].project_id = plan_project_id.clone();

        for (card_index, repo) in repos.iter().enumerate() {
            let card_project = if repo.is_empty() {
                None
            } else {
                card_project_for_path(&mut state.projects, plan_project_id.as_deref(), repo)
            };
            let card = &mut state.plans[plan_index].steps[card_index];
            if card.project_id.is_none() {
                card.project_id = card_project;
            }
            card.legacy_repo.clear();
        }
    }
    changed
}

/// Validates a project the UI picked for a card. Empty or equal to the plan's
/// project means "the plan's project" and is stored as `None`.
pub fn card_project_choice(
    projects: &[Project],
    plan_project_id: Option<&str>,
    requested: Option<String>,
) -> Result<Option<String>, String> {
    let Some(requested) = requested.filter(|id| !id.is_empty()) else {
        return Ok(None);
    };
    if Some(requested.as_str()) == plan_project_id {
        return Ok(None);
    }
    if !projects.iter().any(|project| project.id == requested) {
        return Err("Project not found".to_string());
    }
    Ok(Some(requested))
}

/// Makes a plan that came from elsewhere (an imported file or a peer) safe to
/// store: project ids are machine-local, so unknown ones are dropped, legacy
/// `repo` folders are mapped onto local projects, and the plan is put in
/// `project_id` (or left unassigned).
pub fn adopt_foreign_plan(state: &mut AppState, plan: &mut Plan, project_id: Option<String>) {
    let known = |state: &AppState, id: &Option<String>| {
        id.as_deref()
            .is_some_and(|id| state.projects.iter().any(|project| project.id == id))
    };
    plan.project_id =
        project_id.filter(|id| state.projects.iter().any(|project| &project.id == id));
    let plan_project_id = plan.project_id.clone();
    for card in &mut plan.steps {
        let legacy = std::mem::take(&mut card.legacy_repo);
        if !legacy.trim().is_empty() {
            card.project_id =
                card_project_for_path(&mut state.projects, plan_project_id.as_deref(), &legacy);
        } else if !known(state, &card.project_id) || card.project_id == plan_project_id {
            card.project_id = None;
        }
    }
}

fn load_state_from(path: &std::path::Path) -> AppState {
    let data = match std::fs::read_to_string(path) {
        Ok(data) => data,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return AppState::default(),
        Err(error) => {
            quarantine_corrupt_file(path, &error.to_string());
            return AppState::default();
        }
    };
    match serde_json::from_str::<AppState>(&data) {
        Ok(mut state) => {
            if migrate_legacy_repos(&mut state) {
                // Older FlowPlan versions only understand `repo`; keep the
                // original file so going back to one loses nothing.
                let backup = path.with_extension("json.pre-projects");
                if !backup.exists() {
                    let _ = std::fs::copy(path, &backup);
                }
                save_state_to(&state, path);
            }
            state
        }
        Err(error) => {
            quarantine_corrupt_file(path, &error.to_string());
            AppState::default()
        }
    }
}

/// Writes through a temporary file and a rename, so a crash mid-write leaves
/// either the old file or the new one, never a truncated one.
pub fn write_atomic(path: &std::path::Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension(format!("tmp-{}", std::process::id()));
    {
        let mut file = std::fs::File::create(&tmp)?;
        file.write_all(data)?;
        file.sync_all()?;
    }
    std::fs::rename(&tmp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

/// Checks a plan's dependency graph: every dependency must name another card
/// of the plan, and the graph must be acyclic. The error is written for an
/// agent to act on.
pub fn validate_dependencies(cards: &[Card]) -> Result<(), String> {
    let ids: std::collections::HashSet<&str> = cards.iter().map(|card| card.id.as_str()).collect();
    for card in cards {
        for dependency in &card.dependencies {
            if dependency == &card.id {
                return Err(format!("Card '{}' cannot depend on itself.", card.title));
            }
            if !ids.contains(dependency.as_str()) {
                let mut known: Vec<&str> = ids.iter().copied().collect();
                known.sort_unstable();
                return Err(format!(
                    "Card '{}' depends on '{}', which is not a card in this plan. Use an existing card id ({}) or $N for the N-th card in this call.",
                    card.title,
                    dependency,
                    known.join(", ")
                ));
            }
        }
    }

    // Iterative DFS with three colours; a grey node reached again is a cycle.
    let index: HashMap<&str, usize> = cards
        .iter()
        .enumerate()
        .map(|(i, c)| (c.id.as_str(), i))
        .collect();
    let mut colour = vec![0u8; cards.len()];
    for start in 0..cards.len() {
        if colour[start] != 0 {
            continue;
        }
        let mut stack = vec![(start, 0usize)];
        colour[start] = 1;
        while let Some((node, next_dep)) = stack.pop() {
            if let Some(dependency) = cards[node].dependencies.get(next_dep) {
                stack.push((node, next_dep + 1));
                let child = index[dependency.as_str()];
                match colour[child] {
                    0 => {
                        colour[child] = 1;
                        stack.push((child, 0));
                    }
                    1 => {
                        return Err(format!(
                            "Dependencies form a cycle through '{}' and '{}'. A card may only depend on cards that come before it.",
                            cards[node].title, cards[child].title
                        ));
                    }
                    _ => {}
                }
            } else {
                colour[node] = 2;
            }
        }
    }
    Ok(())
}

/// Drops feedback whose card no longer exists in any plan, so agents are not
/// handed pending feedback for deleted cards.
pub fn prune_orphan_feedback(state: &mut AppState) {
    let card_ids: std::collections::HashSet<&str> = state
        .plans
        .iter()
        .flat_map(|plan| plan.steps.iter().map(|card| card.id.as_str()))
        .collect();
    let kept: Vec<Feedback> = state
        .feedbacks
        .iter()
        .filter(|feedback| card_ids.contains(feedback.card_id.as_str()))
        .cloned()
        .collect();
    state.feedbacks = kept;
}

pub fn save_state(state: &AppState) {
    save_state_to(state, &state_file());
}

fn save_state_to(state: &AppState, path: &std::path::Path) {
    match serde_json::to_vec_pretty(state) {
        Ok(data) => {
            if let Err(error) = write_atomic(path, &data) {
                eprintln!("[flowplan] Failed to save state: {error}");
            }
        }
        Err(error) => eprintln!("[flowplan] Failed to serialize state: {error}"),
    }
}

pub fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardSummary {
    pub id: String,
    pub title: String,
    #[serde(rename = "type")]
    pub card_type: String,
    pub description_len: usize,
    pub files_count: usize,
    pub files: Vec<String>,
    pub dependencies: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum HistoryActor {
    Ui,
    Agent,
    Collab,
    #[default]
    System,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum HistorySource {
    Rest,
    Mcp,
    Undo,
    Redo,
    #[default]
    System,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum HistoryChangeKind {
    PlanCreated,
    CardAdded,
    CardRemoved,
    CardUpdated,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPlanSnapshot {
    pub id: String,
    pub title: String,
    pub icon: String,
    pub description: String,
    pub created_at: u64,
    pub pinned: bool,
    #[serde(default)]
    pub cards: Vec<Card>,
    #[serde(default)]
    pub positions: HashMap<String, Position>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryChange {
    pub kind: HistoryChangeKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default)]
    pub changed_fields: Vec<String>,
    #[serde(default)]
    pub dependencies_added: Vec<String>,
    #[serde(default)]
    pub dependencies_removed: Vec<String>,
    #[serde(default)]
    pub files_added: Vec<String>,
    #[serde(default)]
    pub files_removed: Vec<String>,
    #[serde(default)]
    pub file_changes_updated: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub before: Option<Card>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after: Option<Card>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub revision: u64,
    #[serde(default)]
    pub timestamp: u64,
    #[serde(default)]
    pub actor: HistoryActor,
    #[serde(default)]
    pub actor_id: Option<String>,
    #[serde(default)]
    pub actor_avatar_seed: Option<String>,
    #[serde(default)]
    pub source: HistorySource,
    #[serde(default)]
    pub tx_id: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub changes: Vec<HistoryChange>,
    #[serde(default)]
    pub snapshot: HistoryPlanSnapshot,
    #[serde(default)]
    pub action: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub previous_cards: Vec<CardSummary>,
    pub cards: Vec<CardSummary>,
    #[serde(default)]
    pub previous_full_cards: Vec<Card>,
    #[serde(default)]
    pub full_cards: Vec<Card>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanHistory {
    pub plan_id: String,
    pub entries: Vec<HistoryEntry>,
}

impl Card {
    pub fn to_summary(&self) -> CardSummary {
        CardSummary {
            id: self.id.clone(),
            title: self.title.clone(),
            card_type: self.card_type.as_str().to_string(),
            description_len: self.description.len(),
            files_count: self.files.len(),
            files: self.files.clone(),
            dependencies: self.dependencies.clone(),
        }
    }
}

impl CardType {
    pub fn as_str(&self) -> &'static str {
        match self {
            CardType::Research => "research",
            CardType::Planning => "planning",
            CardType::Create => "create",
            CardType::Edit => "edit",
            CardType::Test => "test",
        }
    }
}

impl HistoryPlanSnapshot {
    pub fn from_parts(plan: &Plan, positions: Option<&HashMap<String, Position>>) -> Self {
        Self {
            id: plan.id.clone(),
            title: plan.title.clone(),
            icon: plan.icon.clone(),
            description: plan.description.clone(),
            created_at: plan.created_at,
            pinned: plan.pinned,
            cards: plan.steps.clone(),
            positions: positions.cloned().unwrap_or_default(),
        }
    }
}

fn history_dir() -> PathBuf {
    state_dir().join("history")
}

fn history_file(plan_id: &str) -> Option<PathBuf> {
    valid_id(plan_id).then(|| history_dir().join(format!("{plan_id}.json")))
}

pub fn load_history(plan_id: &str) -> PlanHistory {
    history_file(plan_id)
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|data| serde_json::from_str(&data).ok())
        .unwrap_or_else(|| PlanHistory {
            plan_id: plan_id.to_string(),
            entries: Vec::new(),
        })
}

pub fn save_history(history: &PlanHistory) {
    let Some(path) = history_file(&history.plan_id) else {
        eprintln!("[flowplan] Refusing to save history for invalid plan id");
        return;
    };
    match serde_json::to_vec(history) {
        Ok(data) => {
            if let Err(error) = write_atomic(&path, &data) {
                eprintln!("[flowplan] Failed to save history: {error}");
            }
        }
        Err(error) => eprintln!("[flowplan] Failed to serialize history: {error}"),
    }
}

pub fn delete_history(plan_id: &str) {
    if let Some(path) = history_file(plan_id) {
        let _ = std::fs::remove_file(path);
    }
}

const MAX_HISTORY_ENTRIES: usize = 200;

fn are_string_vectors_equal(prev: &[String], next: &[String]) -> bool {
    prev.len() == next.len() && prev.iter().zip(next.iter()).all(|(a, b)| a == b)
}

fn are_cards_equal(before: &Card, after: &Card) -> bool {
    before.title == after.title
        && before.description == after.description
        && before.card_type == after.card_type
        && before.project_id == after.project_id
        && before.order == after.order
        && are_string_vectors_equal(&before.files, &after.files)
        && are_string_vectors_equal(&before.dependencies, &after.dependencies)
        && before.dependency_notes == after.dependency_notes
        && before.file_changes == after.file_changes
}

fn diff_strings(before: &[String], after: &[String]) -> (Vec<String>, Vec<String>) {
    let mut added = after
        .iter()
        .filter(|value| !before.contains(value))
        .cloned()
        .collect::<Vec<_>>();
    let mut removed = before
        .iter()
        .filter(|value| !after.contains(value))
        .cloned()
        .collect::<Vec<_>>();
    added.sort();
    removed.sort();
    (added, removed)
}

fn diff_file_change_paths(
    before: &HashMap<String, FileChange>,
    after: &HashMap<String, FileChange>,
) -> Vec<String> {
    let mut updated = after
        .iter()
        .filter_map(|(path, next_change)| match before.get(path) {
            Some(prev_change) if prev_change == next_change => None,
            _ => Some(path.clone()),
        })
        .collect::<Vec<_>>();

    for path in before.keys() {
        if !after.contains_key(path) {
            updated.push(path.clone());
        }
    }

    updated.sort();
    updated.dedup();
    updated
}

fn collect_changed_fields(before: &Card, after: &Card) -> Vec<String> {
    let mut fields = Vec::new();
    if before.title != after.title {
        fields.push("title".to_string());
    }
    if before.description != after.description {
        fields.push("description".to_string());
    }
    if before.card_type != after.card_type {
        fields.push("type".to_string());
    }
    if before.project_id != after.project_id {
        fields.push("project".to_string());
    }
    if before.order != after.order {
        fields.push("order".to_string());
    }
    fields
}

/// The change that turns `before` into `after` for one card, or `None` when
/// nothing a history entry shows changed.
fn card_change(before: Option<&Card>, after: Option<&Card>) -> Option<HistoryChange> {
    let empty = |kind, card: &Card| HistoryChange {
        kind,
        card_id: Some(card.id.clone()),
        title: Some(card.title.clone()),
        changed_fields: Vec::new(),
        dependencies_added: Vec::new(),
        dependencies_removed: Vec::new(),
        files_added: Vec::new(),
        files_removed: Vec::new(),
        file_changes_updated: Vec::new(),
        before: None,
        after: None,
    };
    match (before, after) {
        (None, None) => None,
        (None, Some(card)) => Some(HistoryChange {
            after: Some(card.clone()),
            ..empty(HistoryChangeKind::CardAdded, card)
        }),
        (Some(card), None) => Some(HistoryChange {
            before: Some(card.clone()),
            ..empty(HistoryChangeKind::CardRemoved, card)
        }),
        (Some(before_card), Some(card)) => {
            if are_cards_equal(before_card, card) {
                return None;
            }
            let (dependencies_added, dependencies_removed) =
                diff_strings(&before_card.dependencies, &card.dependencies);
            let (files_added, files_removed) = diff_strings(&before_card.files, &card.files);
            Some(HistoryChange {
                changed_fields: collect_changed_fields(before_card, card),
                dependencies_added,
                dependencies_removed,
                files_added,
                files_removed,
                file_changes_updated: diff_file_change_paths(
                    &before_card.file_changes,
                    &card.file_changes,
                ),
                before: Some(before_card.clone()),
                after: Some(card.clone()),
                ..empty(HistoryChangeKind::CardUpdated, card)
            })
        }
    }
}

/// Folds the changes of a later write into those of an earlier one in the same
/// transaction: per card, from its state before the first to its state after
/// the last. A card added and then removed again leaves no change.
fn merge_history_changes(
    earlier: Vec<HistoryChange>,
    later: Vec<HistoryChange>,
) -> Vec<HistoryChange> {
    let mut order: Vec<String> = Vec::new();
    let mut spans: HashMap<String, (Option<Card>, Option<Card>)> = HashMap::new();
    let mut other = Vec::new();
    for (index, change) in earlier.into_iter().chain(later).enumerate() {
        let Some(card_id) = change
            .card_id
            .clone()
            .filter(|_| change.kind != HistoryChangeKind::PlanCreated)
        else {
            other.push((index, change));
            continue;
        };
        match spans.get_mut(&card_id) {
            Some(span) => span.1 = change.after,
            None => {
                order.push(card_id.clone());
                spans.insert(card_id, (change.before, change.after));
            }
        }
    }
    let mut merged: Vec<HistoryChange> = other.into_iter().map(|(_, change)| change).collect();
    for card_id in order {
        if let Some((before, after)) = spans.remove(&card_id) {
            merged.extend(card_change(before.as_ref(), after.as_ref()));
        }
    }
    merged
}

pub fn build_history_changes(before_plan: Option<&Plan>, after_plan: &Plan) -> Vec<HistoryChange> {
    let before_map: HashMap<&str, &Card> = before_plan
        .map(|plan| {
            plan.steps
                .iter()
                .map(|card| (card.id.as_str(), card))
                .collect()
        })
        .unwrap_or_default();
    let after_map = after_plan
        .steps
        .iter()
        .map(|card| (card.id.as_str(), card))
        .collect::<HashMap<_, _>>();

    let added_or_updated = after_plan
        .steps
        .iter()
        .filter_map(|card| card_change(before_map.get(card.id.as_str()).copied(), Some(card)));
    let removed = before_plan
        .into_iter()
        .flat_map(|plan| plan.steps.iter())
        .filter(|card| !after_map.contains_key(card.id.as_str()))
        .filter_map(|card| card_change(Some(card), None));
    added_or_updated.chain(removed).collect()
}

fn build_history_summary(changes: &[HistoryChange]) -> String {
    if changes.is_empty() {
        return "Updated plan".to_string();
    }

    if changes.len() == 1 {
        let change = &changes[0];
        return match change.kind {
            HistoryChangeKind::PlanCreated => "Created plan".to_string(),
            HistoryChangeKind::CardAdded => {
                format!(
                    "Added card: {}",
                    change.title.as_deref().unwrap_or("Untitled")
                )
            }
            HistoryChangeKind::CardRemoved => {
                format!(
                    "Removed card: {}",
                    change.title.as_deref().unwrap_or("Untitled")
                )
            }
            HistoryChangeKind::CardUpdated => {
                let dep_only = change.changed_fields.is_empty()
                    && change.files_added.is_empty()
                    && change.files_removed.is_empty()
                    && change.file_changes_updated.is_empty()
                    && (!change.dependencies_added.is_empty()
                        || !change.dependencies_removed.is_empty());
                if dep_only {
                    format!(
                        "Updated dependencies: {}",
                        change.title.as_deref().unwrap_or("Untitled")
                    )
                } else {
                    format!(
                        "Updated card: {}",
                        change.title.as_deref().unwrap_or("Untitled")
                    )
                }
            }
        };
    }

    let added = changes
        .iter()
        .filter(|change| change.kind == HistoryChangeKind::CardAdded)
        .count();
    let removed = changes
        .iter()
        .filter(|change| change.kind == HistoryChangeKind::CardRemoved)
        .count();
    let updated = changes
        .iter()
        .filter(|change| change.kind == HistoryChangeKind::CardUpdated)
        .count();

    if added == changes.len() {
        format!("Added {} cards", added)
    } else if removed == changes.len() {
        format!("Removed {} cards", removed)
    } else if updated == changes.len() {
        format!("Updated {} cards", updated)
    } else {
        format!("Applied {} changes", changes.len())
    }
}

fn build_action_label(changes: &[HistoryChange]) -> String {
    if changes.is_empty() {
        return "update_card".to_string();
    }

    if changes.len() == 1 {
        return match changes[0].kind {
            HistoryChangeKind::PlanCreated => "create".to_string(),
            HistoryChangeKind::CardAdded => "add_card".to_string(),
            HistoryChangeKind::CardRemoved => "remove_card".to_string(),
            HistoryChangeKind::CardUpdated => "update_card".to_string(),
        };
    }

    let all_added = changes
        .iter()
        .all(|change| change.kind == HistoryChangeKind::CardAdded);
    let all_removed = changes
        .iter()
        .all(|change| change.kind == HistoryChangeKind::CardRemoved);

    if all_added {
        "add_cards".to_string()
    } else if all_removed {
        "remove_cards".to_string()
    } else {
        "update_card".to_string()
    }
}

pub fn append_history_entry(
    plan: &Plan,
    positions: Option<&HashMap<String, Position>>,
    actor: HistoryActor,
    actor_id: Option<String>,
    actor_avatar_seed: Option<String>,
    source: HistorySource,
    tx_id: Option<String>,
    changes: Vec<HistoryChange>,
    summary: Option<String>,
) {
    if changes.is_empty() {
        return;
    }

    let mut history = load_history(&plan.id);
    let summary = summary.unwrap_or_else(|| build_history_summary(&changes));
    let action = build_action_label(&changes);
    let entry = HistoryEntry {
        id: gen_id("hist"),
        revision: 0,
        timestamp: now_millis(),
        actor,
        actor_id,
        actor_avatar_seed,
        source,
        tx_id: tx_id.unwrap_or_else(|| gen_id("tx")),
        summary: summary.clone(),
        changes,
        snapshot: HistoryPlanSnapshot::from_parts(plan, positions),
        action,
        description: summary,
        previous_cards: Vec::new(),
        cards: plan.steps.iter().map(|c| c.to_summary()).collect(),
        previous_full_cards: Vec::new(),
        full_cards: plan.steps.clone(),
    };
    record_history_entry(&mut history, entry);
    save_history(&history);
}

/// Adds `entry` to the history. One user step (an undo, say) can take several
/// writes: an entry that shares its transaction id, source and actor with the
/// newest one joins it instead, so the step stays one row.
fn record_history_entry(history: &mut PlanHistory, mut entry: HistoryEntry) {
    if let Some(last) = history.entries.last_mut().filter(|last| {
        last.tx_id == entry.tx_id && last.source == entry.source && last.actor == entry.actor
    }) {
        let earlier = std::mem::take(&mut last.changes);
        last.changes = merge_history_changes(earlier, entry.changes);
        last.summary = build_history_summary(&last.changes);
        last.description = last.summary.clone();
        last.action = build_action_label(&last.changes);
        last.timestamp = entry.timestamp;
        last.snapshot = entry.snapshot;
        last.cards = entry.cards;
        last.full_cards = entry.full_cards;
        if last.changes.is_empty() {
            history.entries.pop();
        }
        return;
    }

    entry.revision = history
        .entries
        .last()
        .map(|last| last.revision.max(history.entries.len() as u64))
        .unwrap_or(0)
        + 1;
    history.entries.push(entry);
    if history.entries.len() > MAX_HISTORY_ENTRIES {
        let excess = history.entries.len() - MAX_HISTORY_ENTRIES;
        history.entries.drain(..excess);
    }
}

pub fn gen_id(prefix: &str) -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let ts = now_millis();
    let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{}-{}-{:04x}", prefix, ts, seq & 0xFFFF)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("flowplan-test-{name}-{}", gen_id("t")));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn card(id: &str, dependencies: &[&str]) -> Card {
        Card {
            id: id.to_string(),
            title: id.to_string(),
            description: String::new(),
            card_type: CardType::Edit,
            project_id: None,
            legacy_repo: String::new(),
            run: Default::default(),
            run_history: Vec::new(),
            files: Vec::new(),
            dependencies: dependencies.iter().map(|d| d.to_string()).collect(),
            dependency_notes: HashMap::new(),
            file_changes: HashMap::new(),
            order: 0,
        }
    }

    #[test]
    fn valid_id_rejects_path_tricks() {
        assert!(valid_id("plan-1765000000000-00af"));
        assert!(valid_id("card_1"));
        for bad in [
            "",
            "../state",
            "a/b",
            "a\\b",
            "..",
            "x.json",
            "a b",
            &"x".repeat(65),
        ] {
            assert!(!valid_id(bad), "{bad:?} should be rejected");
        }
    }

    fn plan_with(cards: Vec<Card>) -> Plan {
        Plan {
            id: "plan-1".into(),
            title: "P".into(),
            icon: String::new(),
            description: String::new(),
            steps: cards,
            created_at: 0,
            pinned: false,
            project_id: None,
            created_by: None,
        }
    }

    fn entry_for(before: &Plan, after: &Plan, source: HistorySource, tx: &str) -> HistoryEntry {
        let changes = build_history_changes(Some(before), after);
        HistoryEntry {
            id: gen_id("hist"),
            actor: HistoryActor::Ui,
            source,
            tx_id: tx.into(),
            summary: build_history_summary(&changes),
            changes,
            snapshot: HistoryPlanSnapshot::from_parts(after, None),
            ..Default::default()
        }
    }

    #[test]
    fn one_undo_step_is_one_history_entry() {
        // Undoing the delete of `b`, which `c` depended on: re-add b, then
        // restore c's dependency. Two writes, one transaction.
        let without_b = plan_with(vec![card("a", &[]), card("c", &[])]);
        let with_b = plan_with(vec![card("a", &[]), card("c", &[]), card("b", &[])]);
        let restored = plan_with(vec![card("a", &[]), card("c", &["b"]), card("b", &[])]);
        let mut history = PlanHistory {
            plan_id: "plan-1".into(),
            entries: Vec::new(),
        };

        record_history_entry(
            &mut history,
            entry_for(&with_b, &without_b, HistorySource::Rest, "tx-del"),
        );
        record_history_entry(
            &mut history,
            entry_for(&without_b, &with_b, HistorySource::Undo, "tx-undo"),
        );
        record_history_entry(
            &mut history,
            entry_for(&with_b, &restored, HistorySource::Undo, "tx-undo"),
        );

        assert_eq!(history.entries.len(), 2);
        let undo = &history.entries[1];
        assert_eq!(undo.source, HistorySource::Undo);
        assert_eq!(undo.revision, 2);
        assert_eq!(undo.snapshot.cards.len(), 3);
        let kinds: Vec<_> = undo
            .changes
            .iter()
            .map(|c| (c.card_id.clone().unwrap(), c.kind.clone()))
            .collect();
        assert_eq!(
            kinds,
            vec![
                ("b".to_string(), HistoryChangeKind::CardAdded),
                ("c".to_string(), HistoryChangeKind::CardUpdated),
            ]
        );
        assert_eq!(undo.changes[1].dependencies_added, vec!["b".to_string()]);
    }

    #[test]
    fn different_transactions_stay_separate_and_noop_steps_vanish() {
        let empty = plan_with(vec![]);
        let one = plan_with(vec![card("a", &[])]);
        let mut history = PlanHistory {
            plan_id: "plan-1".into(),
            entries: Vec::new(),
        };

        record_history_entry(
            &mut history,
            entry_for(&empty, &one, HistorySource::Redo, "tx-1"),
        );
        record_history_entry(
            &mut history,
            entry_for(&empty, &one, HistorySource::Redo, "tx-2"),
        );
        assert_eq!(history.entries.len(), 2);

        // Added and removed again in one transaction: nothing left to show.
        record_history_entry(
            &mut history,
            entry_for(&one, &empty, HistorySource::Redo, "tx-2"),
        );
        assert_eq!(history.entries.len(), 1);
    }

    #[test]
    fn history_file_refuses_invalid_ids() {
        assert!(history_file("../state").is_none());
        assert!(history_file("plan-1").is_some());
    }

    #[test]
    fn write_atomic_replaces_content_and_leaves_no_temp_file() {
        let dir = temp_dir("atomic");
        let path = dir.join("state.json");
        write_atomic(&path, b"one").unwrap();
        write_atomic(&path, b"two").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "two");
        let entries: Vec<_> = std::fs::read_dir(&dir).unwrap().collect();
        assert_eq!(entries.len(), 1, "temp file left behind");
    }

    #[test]
    fn corrupt_state_is_kept_aside_not_overwritten() {
        let dir = temp_dir("corrupt");
        let path = dir.join("state.json");
        std::fs::write(&path, "{ not json").unwrap();

        let state = load_state_from(&path);
        assert!(state.plans.is_empty());
        assert!(!path.exists(), "corrupt file should have been moved");
        let backups: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_name().to_string_lossy().contains("corrupt"))
            .collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(
            std::fs::read_to_string(backups[0].path()).unwrap(),
            "{ not json"
        );
        assert!(take_startup_warning().is_some());
    }

    #[test]
    fn old_state_without_new_fields_still_loads() {
        let dir = temp_dir("compat");
        let path = dir.join("state.json");
        std::fs::write(
            &path,
            r#"{"plans":[{"id":"plan-1","title":"T","steps":[{"id":"c1","type":"edit"}]}],"feedbacks":[]}"#,
        )
        .unwrap();
        let state = load_state_from(&path);
        assert_eq!(state.plans.len(), 1);
        assert_eq!(state.plans[0].steps[0].id, "c1");
    }

    #[test]
    fn dependencies_must_exist_and_not_cycle() {
        assert!(validate_dependencies(&[
            card("a", &[]),
            card("b", &["a"]),
            card("c", &["a", "b"])
        ])
        .is_ok());

        let missing = validate_dependencies(&[card("a", &["nope"])]).unwrap_err();
        assert!(missing.contains("not a card in this plan"));

        let selfref = validate_dependencies(&[card("a", &["a"])]).unwrap_err();
        assert!(selfref.contains("itself"));

        let cycle =
            validate_dependencies(&[card("a", &["c"]), card("b", &["a"]), card("c", &["b"])])
                .unwrap_err();
        assert!(cycle.contains("cycle"));
    }

    #[test]
    fn archive_run_keeps_runs_newest_first() {
        let mut c = card("a", &[]);
        c.archive_run();
        assert!(
            c.run_history.is_empty(),
            "a card that never ran has nothing to keep"
        );
        for n in 0..(RUN_HISTORY_LIMIT as u64 + 2) {
            c.run = CardRun {
                status: RunStatus::Done,
                started_at: Some(n),
                ..CardRun::default()
            };
            c.archive_run();
        }
        assert_eq!(c.run_history.len(), RUN_HISTORY_LIMIT);
        assert_eq!(
            c.run_history[0].started_at,
            Some(RUN_HISTORY_LIMIT as u64 + 1)
        );
        assert_eq!(c.run.status, RunStatus::Pending);
    }

    #[test]
    fn orphan_feedback_is_pruned() {
        let mut state = AppState::default();
        state.plans.push(Plan {
            id: "p".into(),
            title: String::new(),
            icon: String::new(),
            description: String::new(),
            steps: vec![card("keep", &[])],
            created_at: 0,
            pinned: false,
            project_id: None,
            created_by: None,
        });
        for (id, card_id) in [("f1", "keep"), ("f2", "gone")] {
            state.feedbacks.push(Feedback {
                id: id.into(),
                card_id: card_id.into(),
                feedback_type: FeedbackType::Question,
                text: String::new(),
                answer: None,
                timestamp: 0,
                read: false,
                owner_user_id: String::new(),
                owner_username: String::new(),
                owner_avatar_seed: String::new(),
                resolved: false,
                sent_to_agent: false,
                replies: Vec::new(),
            });
        }
        prune_orphan_feedback(&mut state);
        assert_eq!(state.feedbacks.len(), 1);
        assert_eq!(state.feedbacks[0].id, "f1");
    }

    #[test]
    fn legacy_repos_become_projects() {
        let dir = temp_dir("migrate");
        let api = dir.join("api");
        let web = dir.join("web");
        std::fs::create_dir_all(&api).unwrap();
        std::fs::create_dir_all(&web).unwrap();
        let path = dir.join("state.json");
        let json = serde_json::json!({
            "plans": [{
                "id": "plan-1",
                "steps": [
                    {"id": "a", "type": "edit", "repo": api.to_string_lossy()},
                    {"id": "b", "type": "edit", "repo": format!("{}/", api.to_string_lossy())},
                    {"id": "c", "type": "edit", "repo": web.to_string_lossy()},
                    {"id": "d", "type": "edit", "repo": ""},
                    {"id": "f", "type": "edit", "repo": "web"},
                    {"id": "g", "type": "edit", "repo": "unknown-folder"}
                ]
            }, {
                "id": "plan-2",
                "steps": [{"id": "e", "type": "edit"}]
            }]
        });
        std::fs::write(&path, json.to_string()).unwrap();

        let state = load_state_from(&path);
        assert_eq!(
            state.projects.len(),
            2,
            "trailing slash must not create a duplicate"
        );
        let api_id = state
            .projects
            .iter()
            .find(|p| p.name == "api")
            .unwrap()
            .id
            .clone();
        let web_id = state
            .projects
            .iter()
            .find(|p| p.name == "web")
            .unwrap()
            .id
            .clone();
        let plan = &state.plans[0];
        assert_eq!(plan.project_id.as_deref(), Some(api_id.as_str()));
        assert_eq!(plan.steps[0].project_id, None);
        assert_eq!(plan.steps[1].project_id, None);
        assert_eq!(plan.steps[2].project_id.as_deref(), Some(web_id.as_str()));
        assert_eq!(plan.steps[3].project_id, None);
        assert_eq!(
            plan.steps[4].project_id.as_deref(),
            Some(web_id.as_str()),
            "bare name resolves"
        );
        assert_eq!(
            plan.steps[5].project_id, None,
            "unresolvable name is dropped"
        );
        assert_eq!(
            state.plans[1].project_id, None,
            "plans without folders stay unassigned"
        );

        // The migration was saved and the legacy field is gone from disk,
        // with the original kept next to it.
        assert!(dir.join("state.json.pre-projects").exists());
        let saved = std::fs::read_to_string(&path).unwrap();
        assert!(!saved.contains("\"repo\""));
        assert_eq!(load_state_from(&path).projects.len(), 2);
    }

    #[test]
    fn project_paths_are_normalized() {
        assert_eq!(normalize_project_path(""), None);
        assert_eq!(normalize_project_path("relative/dir"), None);
        assert_eq!(
            normalize_project_path("/nonexistent/x/"),
            Some("/nonexistent/x".to_string())
        );
        let home = dirs::home_dir().unwrap();
        let home = std::fs::canonicalize(&home).unwrap_or(home);
        assert_eq!(
            normalize_project_path("~"),
            Some(home.to_string_lossy().to_string())
        );
    }

    #[test]
    fn feedback_thread_tracks_who_owes_an_answer() {
        let mut feedback: Feedback = serde_json::from_value(serde_json::json!({
            "id": "f", "cardId": "c", "type": "question", "text": "Why?", "answer": null, "timestamp": 0
        }))
        .unwrap();
        assert!(feedback.awaits_agent());
        feedback.add_agent_answer("Because.".into());
        assert_eq!(feedback.answer.as_deref(), Some("Because."));
        assert!(!feedback.awaits_agent() && feedback.read);
        feedback.add_user_reply("And then?".into());
        assert!(feedback.awaits_agent() && !feedback.read);
        feedback.add_agent_answer("Then this.".into());
        assert_eq!(feedback.replies.len(), 2);
        assert_eq!(feedback.replies[1].author, ReplyAuthor::Agent);
        assert!(!feedback.awaits_agent());
    }
}
