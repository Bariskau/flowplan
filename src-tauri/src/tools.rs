use rmcp::handler::server::tool::ToolRouter;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{CallToolResult, Content, Implementation, ServerCapabilities, ServerInfo};
use rmcp::schemars::JsonSchema;
use rmcp::service::RequestContext;
use rmcp::RoleServer;
use rmcp::{tool, tool_handler, tool_router, ErrorData, ServerHandler};
use serde::Deserialize;
use std::collections::HashMap;

use crate::runs::{self, Caller};
use crate::state::{
    self, Card, CardRun, CardType, Feedback, FileChange, HistoryActor, HistoryChange,
    HistoryChangeKind, HistorySource, Plan, Position, Project, RunStatus, SharedState,
};

pub struct PlannerHandler {
    state: SharedState,
    tool_router: ToolRouter<Self>,
}

impl PlannerHandler {
    pub fn new(state: SharedState) -> Self {
        let tool_router = Self::tool_router();
        Self { state, tool_router }
    }
}

#[derive(Debug, Deserialize, JsonSchema)]
struct CreatePlanParams {
    /// What the plan achieves, in a few words, e.g. "Retry failed uploads".
    title: String,
    /// One emoji shown beside the title in the sidebar.
    icon: String,
    /// The goal and the context a reader needs: why, what is in scope, what is not.
    description: String,
    /// Absolute path of the project folder the work happens in, normally your
    /// current working directory. It must exist. FlowPlan groups the plan
    /// under that project, adding the folder on first use unless the user
    /// only allows existing projects. Ignored when project_id is given.
    #[serde(default)]
    project_path: Option<String>,
    /// Id of a project FlowPlan already knows (see list_projects). Use it to
    /// put the plan in an existing project without passing a path.
    #[serde(default)]
    project_id: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct CardEntry {
    /// What is true when the card is done, e.g. "Retry chunk uploads".
    title: String,
    /// What to do and why, decisions already made, and how to verify it.
    /// Name files and functions. Two to six sentences.
    description: String,
    /// research, planning, create, edit or test: what the card produces.
    card_type: CardType,
    /// Absolute folder of a different project, only for cards that work
    /// outside the plan's project (multi-repo plans). Omit otherwise.
    /// `repo` is accepted as a deprecated alias.
    #[serde(default, alias = "repo")]
    project_path: Option<String>,
    /// Files the card reads for context, relative to the project folder.
    files: Vec<String>,
    /// Cards that must be done first: existing card ids, or "$0", "$1", …
    /// for cards earlier in this same call, by index. Link only real needs.
    dependencies: Vec<String>,
    /// Optional, one per dependency: its kind and a short reason. A
    /// dependency with no note blocks.
    #[serde(default)]
    dependency_notes: Option<Vec<DependencyNoteEntry>>,
    /// Set true for a card that can start right away, needing no other card.
    /// Every other card in a plan that already has cards needs a dependency.
    #[serde(default)]
    independent: bool,
    /// Files the card changes. Start with a one-line summary per file
    /// (intent level); add code later with set_file_change.
    file_changes: Option<Vec<FileChangeEntry>>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct AddCardsParams {
    plan_id: String,
    /// All cards of the step at once, in order. The call adds all of them or,
    /// if any is invalid, none.
    cards: Vec<CardEntry>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct RemoveCardParams {
    plan_id: String,
    card_id: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct GetCardsParams {
    plan_id: String,
    /// Index of the first card to return, for paging. Default 0.
    offset: Option<usize>,
    /// Most cards to return. Default: all.
    limit: Option<usize>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct ListPlansParams {
    /// Only list plans of the project at this absolute folder path.
    #[serde(default)]
    project_path: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct ListProjectsParams {}

#[derive(Debug, Deserialize, JsonSchema)]
struct GetPlanParams {
    plan_id: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct ClearPlanParams {
    plan_id: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct GetAllFeedbackParams {
    /// Only feedback on this plan's cards. In a session FlowPlan started,
    /// feedback is always limited to the card being run.
    #[serde(default)]
    plan_id: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct AnswerFeedbackParams {
    feedback_id: String,
    /// The answer, short and specific. Markdown is rendered. If the person
    /// replied to an earlier answer, this answers their latest reply.
    answer: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct AcknowledgeFeedbackParams {
    /// Directives and issues you acted on.
    feedback_ids: Vec<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct UpdateCardParams {
    plan_id: String,
    card_id: String,
    /// Fields you omit stay as they are.
    title: Option<String>,
    description: Option<String>,
    card_type: Option<CardType>,
    /// Absolute folder of the project this card works in. Pass an empty
    /// string to reset it to the plan's project. `repo` is a deprecated alias.
    #[serde(default, alias = "repo")]
    project_path: Option<String>,
    /// Replaces the list of files read for context.
    files: Option<Vec<String>>,
    /// Replaces the card's dependencies (card ids). No cycles.
    dependencies: Option<Vec<String>>,
    /// Sets the kind and reason of dependencies, by card id; others kept.
    #[serde(default)]
    dependency_notes: Option<Vec<DependencyNoteEntry>>,
    /// Merged by path: files you list are added or updated, others kept.
    file_changes: Option<Vec<FileChangeEntry>>,
    /// Paths whose proposed change should be dropped.
    #[serde(default)]
    remove_file_changes: Option<Vec<String>>,
    order: Option<u32>,
}

/// A proposed change to one file. Give as much detail as you have; start
/// with `summary` alone and add code later with `set_file_change`.
///
/// Detail levels, derived from what you send:
/// - intent: only `summary`.
/// - snippet: `hunks` with `after` only.
/// - diff: every hunk has `before` (exact current text) and `after`.
/// - full: `content` holds the whole new file (best for new files).
/// Why a card depends on another, and whether it has to wait for it.
#[derive(Debug, Deserialize, JsonSchema)]
struct DependencyNoteEntry {
    /// The dependency this note is about: a card id from `dependencies`, or
    /// "$N" for a card earlier in the same add_cards call.
    card: String,
    /// blocks (default): needs that card's result and waits for it.
    /// informs: reads what it learned but can start without it.
    /// same_file: changes the same file, so the two go one after the other.
    #[serde(default)]
    kind: Option<state::DependencyKind>,
    /// One short clause: what this card needs from the other.
    #[serde(default)]
    reason: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct FileChangeEntry {
    /// File path, relative to the project folder.
    path: String,
    /// One sentence: what changes in this file and why it matters.
    #[serde(default)]
    summary: Option<String>,
    /// create, edit, delete or rename. Defaults to edit.
    #[serde(default)]
    change_type: Option<String>,
    /// The whole new file. Use for new or small files; leave out otherwise.
    #[serde(default)]
    content: Option<String>,
    /// Located edits. `before` must be the exact current text (copy it from
    /// the file) so FlowPlan can diff against the disk.
    #[serde(default)]
    hunks: Option<Vec<state::Hunk>>,
    /// Why this approach, when it is not obvious.
    #[serde(default)]
    rationale: Option<String>,
    /// For renames: the current path.
    #[serde(default)]
    old_path: Option<String>,
    /// Language for highlighting; detected from the path when omitted.
    #[serde(default)]
    language: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct SetFileChangeParams {
    plan_id: String,
    card_id: String,
    #[serde(flatten)]
    change: FileChangeEntry,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct GetCardParams {
    plan_id: String,
    card_id: String,
    /// Include each file change's code (content and hunks). Defaults to true.
    #[serde(default)]
    include_file_changes: Option<bool>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct StartCardParams {
    /// Omit when FlowPlan started this session: it already knows the card.
    #[serde(default)]
    plan_id: Option<String>,
    /// Omit when FlowPlan started this session: it already knows the card.
    #[serde(default)]
    card_id: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
enum CompletionStatus {
    /// The card's goal is met and verified.
    Done,
    /// You could not finish; the summary says what blocked you.
    Failed,
    /// The card turned out to be unnecessary; the summary says why.
    Skipped,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct CompleteCardParams {
    status: CompletionStatus,
    /// Handoff note for the person and later cards: what changed, how you
    /// verified it (command and result), and anything the next card needs.
    /// Under about 120 words.
    summary: String,
    /// Omit when FlowPlan started this session.
    #[serde(default)]
    plan_id: Option<String>,
    /// Omit when FlowPlan started this session.
    #[serde(default)]
    card_id: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct GetExecutionGuideParams {}

#[derive(Debug, Deserialize, JsonSchema)]
struct ValidatePlanParams {
    plan_id: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct ReorderCardsParams {
    plan_id: String,
    card_ids: Vec<String>,
}

fn detect_language(path: &str) -> String {
    let ext = path.rsplit('.').next().unwrap_or("");
    match ext {
        "rs" => "rust",
        "ts" | "tsx" => "typescript",
        "js" | "jsx" => "javascript",
        "py" => "python",
        "go" => "go",
        "java" => "java",
        "rb" => "ruby",
        "c" | "h" => "c",
        "cpp" | "cc" | "cxx" | "hpp" => "cpp",
        "cs" => "csharp",
        "swift" => "swift",
        "kt" | "kts" => "kotlin",
        "json" => "json",
        "yaml" | "yml" => "yaml",
        "toml" => "toml",
        "html" | "htm" => "html",
        "css" => "css",
        "scss" | "sass" => "scss",
        "sql" => "sql",
        "sh" | "bash" | "zsh" => "shell",
        "md" | "markdown" => "markdown",
        "xml" => "xml",
        "vue" => "vue",
        "svelte" => "svelte",
        _ => "text",
    }
    .to_string()
}

/// Merges entries into a card's changes by path: fields an entry gives
/// replace the stored ones, the rest are kept. Returns the paths touched.
fn merge_file_changes(
    map: &mut HashMap<String, FileChange>,
    entries: Vec<FileChangeEntry>,
) -> Vec<String> {
    let mut touched = Vec::new();
    for entry in entries {
        let path = entry.path.trim().to_string();
        if path.is_empty() {
            continue;
        }
        let change = map.entry(path.clone()).or_default();
        if let Some(summary) = entry.summary {
            change.summary = summary.trim().to_string();
        }
        if let Some(change_type) = entry.change_type {
            change.change_type = state::normalize_change_type(&change_type);
        }
        if let Some(content) = entry.content {
            change.content = content;
        }
        if let Some(hunks) = entry.hunks {
            change.hunks = hunks;
        }
        if let Some(rationale) = entry.rationale {
            change.rationale = Some(rationale).filter(|text| !text.trim().is_empty());
        }
        if let Some(old_path) = entry.old_path {
            change.old_path = Some(old_path).filter(|text| !text.trim().is_empty());
        }
        change.language = entry
            .language
            .filter(|language| !language.is_empty())
            .unwrap_or_else(|| {
                if change.language.is_empty() {
                    detect_language(&path)
                } else {
                    change.language.clone()
                }
            });
        touched.push(path);
    }
    touched
}

/// Records what the touched files look like now, for drift detection.
fn stamp_base_hashes(state: &mut state::AppState, plan_id: &str, card_id: &str, paths: &[String]) {
    let mut hashes = Vec::new();
    for path in paths {
        if let Some(bytes) = crate::file_changes::read_project_file(state, plan_id, card_id, path) {
            hashes.push((path.clone(), crate::file_changes::sha256_hex(&bytes)));
        }
    }
    if let Some(card) = state
        .plans
        .iter_mut()
        .find(|plan| plan.id == plan_id)
        .and_then(|plan| plan.steps.iter_mut().find(|card| card.id == card_id))
    {
        for (path, hash) in hashes {
            if let Some(change) = card.file_changes.get_mut(&path) {
                if change.base_hash.is_none() && change.change_type != "create" {
                    change.base_hash = Some(hash);
                }
            }
        }
    }
}

fn file_change_overview(card: &Card) -> Vec<serde_json::Value> {
    let mut paths: Vec<&String> = card.file_changes.keys().collect();
    paths.sort();
    paths
        .into_iter()
        .map(|path| {
            let change = &card.file_changes[path];
            let mut json = serde_json::json!({ "path": path, "level": change.level() });
            if change.change_type != "edit" {
                json["changeType"] = serde_json::json!(change.change_type);
            }
            if !change.summary.is_empty() {
                json["summary"] = serde_json::json!(change.summary);
            }
            json
        })
        .collect()
}

/// "api (/Users/me/code/api, id project_1), web (…)" for error hints.
fn known_projects(projects: &[Project]) -> String {
    if projects.is_empty() {
        return "FlowPlan knows no projects yet".into();
    }
    let list: Vec<String> = projects
        .iter()
        .map(|project| format!("{} ({}, id {})", project.name, project.path, project.id))
        .collect();
    format!("Known projects: {}", list.join("; "))
}

/// The project a new plan goes into: an explicit id, else the folder (added
/// when the settings allow and it exists), else the user's default project.
fn resolve_plan_project(
    projects: &mut Vec<Project>,
    project_id: Option<&str>,
    project_path: Option<&str>,
    settings: &crate::mcp_settings::McpSettings,
) -> Result<Option<String>, String> {
    if let Some(id) = project_id.map(str::trim).filter(|id| !id.is_empty()) {
        return if projects.iter().any(|project| project.id == id) {
            Ok(Some(id.to_string()))
        } else {
            Err(format!(
                "No project with id '{id}'. {}.",
                known_projects(projects)
            ))
        };
    }
    if let Some(path) = project_path.map(str::trim).filter(|path| !path.is_empty()) {
        if let Some(normalized) = state::normalize_project_path(path) {
            if let Some(project) = projects.iter().find(|project| project.path == normalized) {
                return Ok(Some(project.id.clone()));
            }
        }
        if settings.new_folder_policy == crate::mcp_settings::NewFolderPolicy::ExistingOnly {
            return Err(format!(
                "'{path}' is not a FlowPlan project, and the user only allows plans in existing projects. Pass project_id of one of them, or ask the user to add the folder. {}.",
                known_projects(projects)
            ));
        }
        crate::mcp_settings::check_folder(path)?;
        return state::find_or_create_project(projects, path)
            .map(Some)
            .ok_or_else(|| format!("'{path}' is not a usable folder path."));
    }
    Ok(settings
        .default_project_id
        .as_deref()
        .filter(|id| projects.iter().any(|project| project.id == *id))
        .map(str::to_string))
}

fn project_path_of(projects: &[Project], project_id: Option<&str>) -> Option<String> {
    let project_id = project_id?;
    projects
        .iter()
        .find(|project| project.id == project_id)
        .map(|project| project.path.clone())
}

/// A card for an agent. `projectPath` appears only when the card works
/// outside its plan's project; otherwise the plan's path applies.
fn card_summary_json(projects: &[Project], plan: &Plan, card: &Card) -> serde_json::Value {
    // Compact: fields at their default are left out, so a large plan fits in
    // an agent's context. The plan's own projectPath is given once, beside
    // the cards; a card names one only when it works elsewhere.
    let mut json = serde_json::json!({
        "id": card.id,
        "title": card.title,
        "type": card.card_type.as_str(),
        "description": card.description,
    });
    let object = json.as_object_mut().expect("object");
    if card.project_id.is_some() && card.project_id != plan.project_id {
        object.insert(
            "projectPath".into(),
            serde_json::json!(project_path_of(projects, card.project_id.as_deref())),
        );
    }
    if !card.files.is_empty() {
        object.insert("files".into(), serde_json::json!(card.files));
    }
    if !card.dependencies.is_empty() {
        object.insert("dependencies".into(), serde_json::json!(card.dependencies));
    }
    if !card.dependency_notes.is_empty() {
        object.insert(
            "dependencyNotes".into(),
            serde_json::json!(card.dependency_notes),
        );
    }
    if !card.file_changes.is_empty() {
        object.insert(
            "fileChanges".into(),
            serde_json::json!(file_change_overview(card)),
        );
    }
    if card.run.status != RunStatus::Pending {
        object.insert("status".into(), serde_json::json!(card.run.status));
    }
    if let Some(summary) = card
        .run
        .summary
        .as_deref()
        .filter(|summary| !summary.is_empty())
    {
        object.insert("resultSummary".into(), serde_json::json!(summary));
    }
    json
}

/// A plan's cards in their order on the plan.
fn ordered_cards(plan: &Plan) -> Vec<&Card> {
    let mut cards: Vec<&Card> = plan.steps.iter().collect();
    cards.sort_by_key(|card| card.order);
    cards
}

/// A card's full id from what an agent passed: the id itself, or (as chat
/// references show it) a `#` and the id's last characters, when exactly one
/// card in the plan ends with them.
fn resolve_card_ref(plan: &Plan, reference: &str) -> String {
    let wanted = reference.trim().trim_start_matches('#');
    if plan.steps.iter().any(|card| card.id == wanted) {
        return wanted.to_string();
    }
    if wanted.len() >= 4 {
        let mut matches = plan.steps.iter().filter(|card| card.id.ends_with(wanted));
        if let (Some(card), None) = (matches.next(), matches.next()) {
            return card.id.clone();
        }
    }
    reference.to_string()
}

fn tool_error(message: impl Into<String>) -> CallToolResult {
    CallToolResult::error(vec![Content::text(message.into())])
}

/// Which card a status tool acts on: the session's own card when the call
/// carries a FlowPlan session token, else the ids the agent passed.
fn resolve_run_target(
    ctx: &RequestContext<RoleServer>,
    plan_id: Option<String>,
    card_id: Option<String>,
) -> Result<(String, String, Option<String>), CallToolResult> {
    let caller = ctx
        .extensions
        .get::<http::request::Parts>()
        .map(|parts| runs::caller_from_headers(&parts.headers))
        .unwrap_or(Caller::Anonymous);
    match caller {
        Caller::Session(run) => {
            if card_id.as_deref().is_some_and(|id| id != run.card_id) {
                return Err(tool_error(format!(
                    "This session runs card '{}'. It cannot change another card's status; finish this one and tell the person which card should run next.",
                    run.card_id
                )));
            }
            Ok((run.plan_id, run.card_id, Some(run.session_id)))
        }
        Caller::Expired => Err(tool_error(
            "This FlowPlan session has ended (its terminal was closed), so it can no longer change card status.",
        )),
        Caller::Anonymous | Caller::Chat(_) => match (plan_id, card_id) {
            (Some(plan_id), Some(card_id)) => Ok((plan_id, card_id, None)),
            _ => Err(tool_error(
                "Pass plan_id and card_id. (They are only optional in sessions FlowPlan started from its Run button.)",
            )),
        },
    }
}

fn append_agent_history(
    plan: &Plan,
    positions: Option<&HashMap<String, Position>>,
    before_plan: Option<&Plan>,
    summary: Option<String>,
) {
    let changes = state::build_history_changes(before_plan, plan);
    state::append_history_entry(
        plan,
        positions,
        HistoryActor::Agent,
        Some("MCP".to_string()),
        None,
        HistorySource::Mcp,
        None,
        changes,
        summary,
    );
}

#[tool_router]
impl PlannerHandler {
    #[tool(description = "Create a new plan board and return its planId.")]
    async fn create_plan(
        &self,
        Parameters(params): Parameters<CreatePlanParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let created_by = match ctx
            .extensions
            .get::<http::request::Parts>()
            .map(|parts| runs::caller_from_headers(&parts.headers))
        {
            Some(Caller::Chat(session_id)) => Some(session_id),
            _ => None,
        };
        self.create_plan_as(params, created_by).await
    }

    #[tool(description = "Add one or more cards to an existing plan.")]
    async fn add_cards(
        &self,
        Parameters(params): Parameters<AddCardsParams>,
    ) -> Result<CallToolResult, ErrorData> {
        let mut guard = self.state.write().await;
        let state = &mut *guard;
        // Projects named by the cards are only kept if the call succeeds.
        let mut projects = state.projects.clone();
        let Some(plan) = state
            .plans
            .iter_mut()
            .find(|plan| plan.id == params.plan_id)
        else {
            return Ok(CallToolResult::error(vec![Content::text(format!(
                "Plan '{}' not found",
                params.plan_id
            ))]));
        };

        if params.cards.is_empty() {
            return Ok(CallToolResult::error(vec![Content::text(
                "No cards provided. Pass at least one item in the cards array.",
            )]));
        }

        let before_plan = plan.clone();
        let generated_ids: Vec<String> = (0..params.cards.len())
            .map(|_| state::gen_id("card"))
            .collect();

        // Build every card first and touch the plan only once all of them are
        // valid, so a rejected call leaves no half-added cards behind.
        let mut new_cards = Vec::with_capacity(params.cards.len());
        for (index, entry) in params.cards.into_iter().enumerate() {
            let has_existing_cards = !plan.steps.is_empty() || index > 0;
            let resolved_dependencies: Vec<String> = entry
                .dependencies
                .into_iter()
                .map(|dependency| {
                    if let Some(idx_str) = dependency.strip_prefix('$') {
                        if let Ok(idx) = idx_str.parse::<usize>() {
                            if idx < generated_ids.len() {
                                return generated_ids[idx].clone();
                            }
                        }
                    }
                    dependency
                })
                .collect();

            if has_existing_cards && resolved_dependencies.is_empty() && !entry.independent {
                return Ok(CallToolResult::error(vec![Content::text(format!(
                    "DEPENDENCY_REQUIRED: Card '{}' has no dependency. Link the card it needs, or pass independent: true if it can start right away. Nothing was added.",
                    entry.title
                ))]));
            }
            let resolve_ref = |reference: &str| -> String {
                if let Some(idx) = reference
                    .strip_prefix('$')
                    .and_then(|n| n.parse::<usize>().ok())
                {
                    if idx < generated_ids.len() {
                        return generated_ids[idx].clone();
                    }
                }
                reference.to_string()
            };
            let dependency_notes = match collect_dependency_notes(
                entry.dependency_notes.unwrap_or_default(),
                &resolved_dependencies,
                resolve_ref,
            ) {
                Ok(notes) => notes,
                Err(message) => {
                    return Ok(tool_error(format!(
                        "Card '{}': {message} Nothing was added.",
                        entry.title
                    )))
                }
            };

            let card_project = match entry.project_path.as_deref().map(str::trim) {
                None | Some("") => None,
                Some(path) => {
                    if state::normalize_project_path(path).is_none() {
                        return Ok(CallToolResult::error(vec![Content::text(format!(
                            "Card '{}': project_path '{path}' is not an absolute path. Nothing was added.",
                            entry.title
                        ))]));
                    }
                    state::card_project_for_path(&mut projects, plan.project_id.as_deref(), path)
                }
            };
            new_cards.push(Card {
                id: generated_ids[index].clone(),
                title: entry.title,
                description: entry.description,
                card_type: entry.card_type,
                project_id: card_project,
                legacy_repo: String::new(),
                run: Default::default(),
                run_history: Vec::new(),
                files: entry.files,
                dependencies: resolved_dependencies,
                dependency_notes,
                file_changes: {
                    let mut changes = HashMap::new();
                    if let Some(entries) = entry.file_changes {
                        merge_file_changes(&mut changes, entries);
                    }
                    changes
                },
                order: (plan.steps.len() + index) as u32,
            });
        }

        let mut candidate_steps = plan.steps.clone();
        candidate_steps.extend(new_cards);
        if let Err(message) = state::validate_dependencies(&candidate_steps) {
            return Ok(CallToolResult::error(vec![Content::text(format!(
                "INVALID_DEPENDENCIES: {message} Nothing was added."
            ))]));
        }
        plan.steps = candidate_steps;
        state.projects = projects;
        let card_ids = generated_ids;
        let to_stamp: Vec<(String, Vec<String>)> = plan
            .steps
            .iter()
            .filter(|card| card_ids.contains(&card.id))
            .map(|card| (card.id.clone(), card.file_changes.keys().cloned().collect()))
            .collect();
        for (card_id, paths) in &to_stamp {
            stamp_base_hashes(state, &params.plan_id, card_id, paths);
        }
        let Some(after_plan) = state
            .plans
            .iter()
            .find(|plan| plan.id == params.plan_id)
            .cloned()
        else {
            return Ok(tool_error("Plan disappeared while adding cards."));
        };
        let snapshot_positions = state.positions.get(&params.plan_id).cloned();
        state::save_state(state);
        append_agent_history(
            &after_plan,
            snapshot_positions.as_ref(),
            Some(&before_plan),
            None,
        );

        Ok(CallToolResult::success(vec![Content::text(
            serde_json::json!({ "cardIds": card_ids }).to_string(),
        )]))
    }

    #[tool(description = "Remove a card and clean dependency references.")]
    async fn remove_card(
        &self,
        Parameters(params): Parameters<RemoveCardParams>,
    ) -> Result<CallToolResult, ErrorData> {
        let mut state = self.state.write().await;
        let Some(plan_index) = state
            .plans
            .iter()
            .position(|plan| plan.id == params.plan_id)
        else {
            return Ok(CallToolResult::error(vec![Content::text(format!(
                "Plan '{}' not found",
                params.plan_id
            ))]));
        };

        let before_plan = state.plans[plan_index].clone();
        let card_ref = resolve_card_ref(&before_plan, &params.card_id);
        let removed_title = before_plan
            .steps
            .iter()
            .find(|card| card.id == card_ref)
            .map(|card| card.title.clone())
            .unwrap_or_else(|| "Untitled".to_string());

        let removed = {
            let plan = &mut state.plans[plan_index];
            let before = plan.steps.len();
            plan.steps.retain(|card| card.id != card_ref);
            if plan.steps.len() == before {
                false
            } else {
                for card in &mut plan.steps {
                    card.dependencies
                        .retain(|dependency| dependency != &card_ref);
                }
                true
            }
        };

        if !removed {
            return Ok(CallToolResult::error(vec![Content::text(format!(
                "Card '{}' not found in plan '{}'",
                params.card_id, params.plan_id
            ))]));
        }

        if let Some(plan_positions) = state.positions.get_mut(&params.plan_id) {
            plan_positions.remove(&card_ref);
        }
        state
            .feedbacks
            .retain(|feedback| feedback.card_id != card_ref);
        let after_plan = state.plans[plan_index].clone();
        let snapshot_positions = state.positions.get(&params.plan_id).cloned();
        state::save_state(&state);
        append_agent_history(
            &after_plan,
            snapshot_positions.as_ref(),
            Some(&before_plan),
            Some(format!("Removed card: {removed_title}")),
        );

        Ok(CallToolResult::success(vec![Content::text("Card removed")]))
    }

    #[tool(description = "Get cards from a plan without file_changes payloads.")]
    async fn get_cards(
        &self,
        Parameters(params): Parameters<GetCardsParams>,
    ) -> Result<CallToolResult, ErrorData> {
        let state = self.state.read().await;
        let Some(plan) = state.plans.iter().find(|plan| plan.id == params.plan_id) else {
            return Ok(CallToolResult::error(vec![Content::text(format!(
                "Plan '{}' not found",
                params.plan_id
            ))]));
        };

        let total = plan.steps.len();
        let offset = params.offset.unwrap_or(0).min(total);
        let limit = params.limit.unwrap_or(total);
        let cards: Vec<serde_json::Value> = ordered_cards(plan)
            .into_iter()
            .skip(offset)
            .take(limit)
            .map(|card| card_summary_json(&state.projects, plan, card))
            .collect();

        Ok(CallToolResult::success(vec![Content::text(
            serde_json::json!({
                "total": total,
                "offset": offset,
                "count": cards.len(),
                "hasMore": offset + cards.len() < total,
                "cards": cards,
            })
            .to_string(),
        )]))
    }

    #[tool(description = "List all plans.")]
    async fn list_plans(
        &self,
        Parameters(params): Parameters<ListPlansParams>,
    ) -> Result<CallToolResult, ErrorData> {
        let state = self.state.read().await;
        let filter = match params.project_path.as_deref().map(str::trim) {
            None | Some("") => None,
            Some(path) => {
                let normalized = state::normalize_project_path(path);
                let project_id = state
                    .projects
                    .iter()
                    .find(|project| Some(&project.path) == normalized.as_ref())
                    .map(|project| project.id.clone());
                // An unknown folder simply has no plans yet.
                Some(project_id.unwrap_or_default())
            }
        };
        let plans: Vec<serde_json::Value> = state
            .plans
            .iter()
            .filter(|plan| match &filter {
                None => true,
                Some(project_id) => plan.project_id.as_deref() == Some(project_id.as_str()),
            })
            .map(|plan| {
                serde_json::json!({
                    "id": plan.id,
                    "title": plan.title,
                    "icon": plan.icon,
                    "cardCount": plan.steps.len(),
                    "projectPath": project_path_of(&state.projects, plan.project_id.as_deref()),
                })
            })
            .collect();
        Ok(CallToolResult::success(vec![Content::text(
            serde_json::to_string(&plans).unwrap_or_default(),
        )]))
    }

    #[tool(
        description = "Mark a card as running. Call it before you change anything for the card. In a session FlowPlan started, no arguments are needed."
    )]
    async fn start_card(
        &self,
        Parameters(params): Parameters<StartCardParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let (plan_id, card_id, session_id) =
            match resolve_run_target(&ctx, params.plan_id, params.card_id) {
                Ok(target) => target,
                Err(error) => return Ok(error),
            };
        let mut state = self.state.write().await;
        let Some(plan) = state.plans.iter_mut().find(|plan| plan.id == plan_id) else {
            return Ok(tool_error(format!("Plan '{plan_id}' not found")));
        };
        let plan_title = plan.title.clone();
        let card_id = resolve_card_ref(plan, &card_id);
        let card_ref = card_id.clone();
        let Some(card) = plan.steps.iter_mut().find(|card| card.id == card_ref) else {
            return Ok(tool_error(format!(
                "Card '{card_id}' not found in plan '{plan_id}'"
            )));
        };
        if card.run.status == RunStatus::Running
            && session_id.is_none()
            && card.run.session_id.is_some()
        {
            return Ok(tool_error(
                "This card is already running in a FlowPlan terminal. Pick another card, or ask the person to stop that run.",
            ));
        }
        let tool = card.run.tool;
        card.run = CardRun {
            status: RunStatus::Running,
            summary: None,
            started_at: card
                .run
                .started_at
                .filter(|_| session_id.is_some())
                .or(Some(state::now_millis())),
            finished_at: None,
            tool,
            session_id: session_id.or(card.run.session_id.take()),
            exit_code: None,
        };
        let title = card.title.clone();
        let blocking: Vec<String> = card.blocking_dependencies().cloned().collect();
        let unfinished: Vec<String> = plan
            .steps
            .iter()
            .filter(|candidate| {
                blocking.contains(&candidate.id) && !candidate.run.status.is_finished()
            })
            .map(|candidate| candidate.title.clone())
            .collect();
        state::save_state(&state);
        let mut text = format!("Card '{title}' in plan '{plan_title}' is now running.");
        if !unfinished.is_empty() {
            text.push_str(&format!(
                " Note: these cards it depends on are not done yet: {}. Check that what you need from them exists before relying on it.",
                unfinished.join(", ")
            ));
        }
        Ok(CallToolResult::success(vec![Content::text(text)]))
    }

    #[tool(
        description = "Report the result of the card you ran: done, failed or skipped, with a short handoff summary. Call it once, at the end, after verifying your work."
    )]
    async fn complete_card(
        &self,
        Parameters(params): Parameters<CompleteCardParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let (plan_id, card_id, _) = match resolve_run_target(&ctx, params.plan_id, params.card_id) {
            Ok(target) => target,
            Err(error) => return Ok(error),
        };
        let summary = params.summary.trim().to_string();
        if summary.is_empty() {
            return Ok(tool_error(
                "summary is empty. Say what changed and how you verified it; later cards rely on it.",
            ));
        }
        let mut state = self.state.write().await;
        let Some(plan) = state.plans.iter_mut().find(|plan| plan.id == plan_id) else {
            return Ok(tool_error(format!("Plan '{plan_id}' not found")));
        };
        let card_id = resolve_card_ref(plan, &card_id);
        let card_ref = card_id.clone();
        let Some(card) = plan.steps.iter_mut().find(|card| card.id == card_ref) else {
            return Ok(tool_error(format!(
                "Card '{card_id}' not found in plan '{plan_id}'"
            )));
        };
        card.run.status = match params.status {
            CompletionStatus::Done => RunStatus::Done,
            CompletionStatus::Failed => RunStatus::Failed,
            CompletionStatus::Skipped => RunStatus::Skipped,
        };
        card.run.summary = Some(summary.chars().take(4000).collect());
        card.run.finished_at = Some(state::now_millis());
        let finished_id = card.id.clone();
        // Cards that just became ready: every dependency finished.
        let ready: Vec<String> = plan
            .steps
            .iter()
            .filter(|candidate| {
                candidate.run.status == RunStatus::Pending
                    && candidate.dependencies.contains(&finished_id)
                    && candidate.blocking_dependencies().all(|id| {
                        plan.steps
                            .iter()
                            .find(|dependency| &dependency.id == id)
                            .is_some_and(|dependency| dependency.run.status.is_finished())
                    })
            })
            .map(|candidate| candidate.title.clone())
            .collect();
        state::save_state(&state);
        let mut text =
            "Recorded. The card's status and summary are now on the FlowPlan graph.".to_string();
        if !ready.is_empty() {
            text.push_str(&format!(
                " Now ready to run: {}. Do not start them yourself; tell the person, who decides what runs next.",
                ready.join(", ")
            ));
        }
        Ok(CallToolResult::success(vec![Content::text(text)]))
    }

    #[tool(
        description = "Check a plan's graph: cycles, dependencies on missing cards, cards linked to nothing, cards that change the same file with no order between them, and cards with almost no description. Run it after building or changing a plan, and fix what it reports."
    )]
    async fn validate_plan(
        &self,
        Parameters(params): Parameters<ValidatePlanParams>,
    ) -> Result<CallToolResult, ErrorData> {
        let state = self.state.read().await;
        let Some(plan) = state.plans.iter().find(|plan| plan.id == params.plan_id) else {
            return Ok(CallToolResult::error(vec![Content::text(format!(
                "Plan '{}' not found. list_plans shows the ids.",
                params.plan_id
            ))]));
        };
        Ok(CallToolResult::success(vec![Content::text(
            validate(plan).to_string(),
        )]))
    }

    #[tool(
        description = "How to run a FlowPlan card: the start → work → verify → complete loop, how to write the summary, and when to ask the person. Read it before running a card if you were not given these instructions."
    )]
    async fn get_execution_guide(
        &self,
        Parameters(_params): Parameters<GetExecutionGuideParams>,
    ) -> Result<CallToolResult, ErrorData> {
        Ok(CallToolResult::success(vec![Content::text(
            crate::agents::EXECUTE_GUIDE,
        )]))
    }

    #[tool(
        description = "List the projects (folders) FlowPlan knows, with how many plans each has. Pass a project's id to create_plan as project_id to put a plan in it, or pass your working directory as project_path."
    )]
    async fn list_projects(
        &self,
        Parameters(_params): Parameters<ListProjectsParams>,
    ) -> Result<CallToolResult, ErrorData> {
        let state = self.state.read().await;
        let projects: Vec<serde_json::Value> = state
            .projects
            .iter()
            .map(|project| {
                serde_json::json!({
                    "id": project.id,
                    "name": project.name,
                    "path": project.path,
                    "planCount": state
                        .plans
                        .iter()
                        .filter(|plan| plan.project_id.as_deref() == Some(project.id.as_str()))
                        .count(),
                })
            })
            .collect();
        Ok(CallToolResult::success(vec![Content::text(
            serde_json::to_string(&projects).unwrap_or_default(),
        )]))
    }

    #[tool(description = "Get a plan and all cards without file_changes.")]
    async fn get_plan(
        &self,
        Parameters(params): Parameters<GetPlanParams>,
    ) -> Result<CallToolResult, ErrorData> {
        let state = self.state.read().await;
        let Some(plan) = state.plans.iter().find(|plan| plan.id == params.plan_id) else {
            return Ok(CallToolResult::error(vec![Content::text(format!(
                "Plan '{}' not found",
                params.plan_id
            ))]));
        };

        let cards: Vec<serde_json::Value> = ordered_cards(plan)
            .into_iter()
            .map(|card| card_summary_json(&state.projects, plan, card))
            .collect();
        Ok(CallToolResult::success(vec![Content::text(
            serde_json::json!({
                "id": plan.id,
                "title": plan.title,
                "icon": plan.icon,
                "description": plan.description,
                "projectPath": project_path_of(&state.projects, plan.project_id.as_deref()),
                "cards": cards,
            })
            .to_string(),
        )]))
    }

    #[tool(description = "Remove all cards from a plan but keep the plan itself.")]
    async fn clear_plan(
        &self,
        Parameters(params): Parameters<ClearPlanParams>,
    ) -> Result<CallToolResult, ErrorData> {
        let mut state = self.state.write().await;
        let Some(plan_index) = state
            .plans
            .iter()
            .position(|plan| plan.id == params.plan_id)
        else {
            return Ok(CallToolResult::error(vec![Content::text(format!(
                "Plan '{}' not found",
                params.plan_id
            ))]));
        };
        let before_plan = state.plans[plan_index].clone();
        state.plans[plan_index].steps.clear();
        if let Some(plan_positions) = state.positions.get_mut(&params.plan_id) {
            plan_positions.clear();
        }
        state::prune_orphan_feedback(&mut state);
        let after_plan = state.plans[plan_index].clone();
        let snapshot_positions = state.positions.get(&params.plan_id).cloned();
        state::save_state(&state);
        append_agent_history(
            &after_plan,
            snapshot_positions.as_ref(),
            Some(&before_plan),
            Some("Cleared plan".to_string()),
        );
        Ok(CallToolResult::success(vec![Content::text("Plan cleared")]))
    }

    #[tool(
        description = "Get pending feedback from the person: questions to answer and directives or issues to act on. Each item may carry a thread (`answer`, then `replies`); the person's latest reply is what needs your answer. Pass plan_id to limit it to one plan."
    )]
    async fn get_all_feedback(
        &self,
        Parameters(params): Parameters<GetAllFeedbackParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let caller = ctx
            .extensions
            .get::<http::request::Parts>()
            .map(|parts| runs::caller_from_headers(&parts.headers))
            .unwrap_or(Caller::Anonymous);
        let state = self.state.read().await;
        // A session sees only its own card's feedback: feedback on other
        // cards is for the agents that run them.
        let card_scope: Option<Vec<String>> = match (&caller, &params.plan_id) {
            (Caller::Session(run), _) => Some(vec![run.card_id.clone()]),
            (_, Some(plan_id)) => Some(
                state
                    .plans
                    .iter()
                    .find(|plan| &plan.id == plan_id)
                    .map(|plan| plan.steps.iter().map(|card| card.id.clone()).collect())
                    .unwrap_or_default(),
            ),
            _ => None,
        };
        let pending: Vec<&Feedback> = state
            .feedbacks
            .iter()
            .filter(|feedback| !feedback.read && !feedback.resolved && feedback.awaits_agent())
            .filter(|feedback| {
                card_scope
                    .as_ref()
                    .is_none_or(|cards| cards.contains(&feedback.card_id))
            })
            .collect();
        Ok(CallToolResult::success(vec![Content::text(
            serde_json::to_string(&pending).unwrap_or_default(),
        )]))
    }

    #[tool(description = "Mark directive/issue feedback as acknowledged.")]
    async fn acknowledge_feedback(
        &self,
        Parameters(params): Parameters<AcknowledgeFeedbackParams>,
    ) -> Result<CallToolResult, ErrorData> {
        let mut state = self.state.write().await;
        let mut acknowledged = 0usize;
        for feedback in &mut state.feedbacks {
            if params.feedback_ids.contains(&feedback.id) {
                feedback.read = true;
                acknowledged += 1;
            }
        }
        state::save_state(&state);
        Ok(CallToolResult::success(vec![Content::text(
            serde_json::json!({ "ok": true, "acknowledged": acknowledged }).to_string(),
        )]))
    }

    #[tool(
        description = "Answer feedback: a question, or the person's latest reply in an item's thread. The answer joins the thread they see on the card."
    )]
    async fn answer_feedback(
        &self,
        Parameters(params): Parameters<AnswerFeedbackParams>,
    ) -> Result<CallToolResult, ErrorData> {
        let mut state = self.state.write().await;
        let Some(feedback) = state
            .feedbacks
            .iter_mut()
            .find(|feedback| feedback.id == params.feedback_id)
        else {
            return Ok(CallToolResult::error(vec![Content::text(format!(
                "Feedback '{}' not found",
                params.feedback_id
            ))]));
        };
        if params.answer.trim().is_empty() {
            return Ok(tool_error("answer is empty."));
        }
        feedback.add_agent_answer(params.answer);
        state::save_state(&state);
        Ok(CallToolResult::success(vec![Content::text(
            serde_json::json!({ "ok": true }).to_string(),
        )]))
    }

    #[tool(description = "Partially update a single card.")]
    async fn update_card(
        &self,
        Parameters(params): Parameters<UpdateCardParams>,
    ) -> Result<CallToolResult, ErrorData> {
        let mut guard = self.state.write().await;
        let state = &mut *guard;
        let mut projects = state.projects.clone();
        let Some(plan) = state
            .plans
            .iter_mut()
            .find(|plan| plan.id == params.plan_id)
        else {
            return Ok(CallToolResult::error(vec![Content::text(format!(
                "Plan '{}' not found",
                params.plan_id
            ))]));
        };
        let before_plan = plan.clone();
        // None = leave as is; Some(None) = the plan's project.
        let next_card_project = match params.project_path.as_deref().map(str::trim) {
            None => None,
            Some("") => Some(None),
            Some(path) => {
                if state::normalize_project_path(path).is_none() {
                    return Ok(CallToolResult::error(vec![Content::text(format!(
                        "project_path '{path}' is not an absolute path. Nothing was changed."
                    ))]));
                }
                Some(state::card_project_for_path(
                    &mut projects,
                    plan.project_id.as_deref(),
                    path,
                ))
            }
        };
        let card_ref = resolve_card_ref(plan, &params.card_id);
        let Some(card) = plan.steps.iter_mut().find(|card| card.id == card_ref) else {
            return Ok(CallToolResult::error(vec![Content::text(format!(
                "Card '{}' not found in plan '{}'",
                params.card_id, params.plan_id
            ))]));
        };

        if let Some(title) = params.title {
            card.title = title;
        }
        if let Some(description) = params.description {
            card.description = description;
        }
        if let Some(card_type) = params.card_type {
            card.card_type = card_type;
        }
        if let Some(project_id) = next_card_project {
            card.project_id = project_id;
        }
        if let Some(files) = params.files {
            card.files = files;
        }
        if let Some(dependencies) = params.dependencies {
            card.dependencies = dependencies;
        }
        if let Some(notes) = params.dependency_notes {
            let dependencies = card.dependencies.clone();
            match collect_dependency_notes(notes, &dependencies, |reference| reference.to_string())
            {
                Ok(notes) => card.dependency_notes.extend(notes),
                Err(message) => {
                    *plan = before_plan;
                    return Ok(tool_error(format!("{message} The card was not changed.")));
                }
            }
        }
        card.prune_dependency_notes();
        if let Some(order) = params.order {
            card.order = order;
        }
        let mut touched = Vec::new();
        if let Some(file_changes) = params.file_changes {
            touched = merge_file_changes(&mut card.file_changes, file_changes);
        }
        if let Some(remove) = &params.remove_file_changes {
            for path in remove {
                card.file_changes.remove(path.trim());
            }
        }

        if let Err(message) = state::validate_dependencies(&plan.steps) {
            *plan = before_plan;
            return Ok(CallToolResult::error(vec![Content::text(format!(
                "INVALID_DEPENDENCIES: {message} The card was not changed."
            ))]));
        }

        stamp_base_hashes(state, &params.plan_id, &card_ref, &touched);
        let Some(after_plan) = state
            .plans
            .iter()
            .find(|plan| plan.id == params.plan_id)
            .cloned()
        else {
            return Ok(tool_error("Plan disappeared while updating the card."));
        };
        let snapshot_positions = state.positions.get(&params.plan_id).cloned();
        state::save_state(state);
        append_agent_history(
            &after_plan,
            snapshot_positions.as_ref(),
            Some(&before_plan),
            None,
        );

        Ok(CallToolResult::success(vec![Content::text(
            serde_json::json!({ "ok": true, "cardId": card_ref }).to_string(),
        )]))
    }

    #[tool(
        description = "Add or upgrade the proposed change for one file of a card, e.g. from a summary to real before/after hunks. Fields you give replace the stored ones; others are kept."
    )]
    async fn set_file_change(
        &self,
        Parameters(params): Parameters<SetFileChangeParams>,
    ) -> Result<CallToolResult, ErrorData> {
        let mut guard = self.state.write().await;
        let state = &mut *guard;
        let Some(plan) = state
            .plans
            .iter_mut()
            .find(|plan| plan.id == params.plan_id)
        else {
            return Ok(tool_error(format!("Plan '{}' not found", params.plan_id)));
        };
        let before_plan = plan.clone();
        let card_ref = resolve_card_ref(plan, &params.card_id);
        let Some(card) = plan.steps.iter_mut().find(|card| card.id == card_ref) else {
            let ids: Vec<&str> = plan.steps.iter().map(|card| card.id.as_str()).collect();
            return Ok(tool_error(format!(
                "Card '{}' not found. Cards in this plan: {}",
                params.card_id,
                ids.join(", ")
            )));
        };
        let path = params.change.path.trim().to_string();
        if path.is_empty() {
            return Ok(tool_error("path is empty."));
        }
        if !card.files.contains(&path) {
            card.files.push(path.clone());
        }
        let touched = merge_file_changes(&mut card.file_changes, vec![params.change]);
        let level = card.file_changes.get(&path).map(|change| change.level());
        stamp_base_hashes(state, &params.plan_id, &card_ref, &touched);
        let Some(after_plan) = state
            .plans
            .iter()
            .find(|plan| plan.id == params.plan_id)
            .cloned()
        else {
            return Ok(tool_error("Plan disappeared while updating the card."));
        };
        let snapshot_positions = state.positions.get(&params.plan_id).cloned();
        state::save_state(state);
        append_agent_history(
            &after_plan,
            snapshot_positions.as_ref(),
            Some(&before_plan),
            None,
        );
        Ok(CallToolResult::success(vec![Content::text(
            serde_json::json!({ "ok": true, "path": path, "level": level }).to_string(),
        )]))
    }

    #[tool(description = "Get one card, including the code of its proposed file changes.")]
    async fn get_card(
        &self,
        Parameters(params): Parameters<GetCardParams>,
    ) -> Result<CallToolResult, ErrorData> {
        let state = self.state.read().await;
        let Some(plan) = state.plans.iter().find(|plan| plan.id == params.plan_id) else {
            return Ok(tool_error(format!("Plan '{}' not found", params.plan_id)));
        };
        let card_ref = resolve_card_ref(plan, &params.card_id);
        let Some(card) = plan.steps.iter().find(|card| card.id == card_ref) else {
            let ids: Vec<&str> = plan.steps.iter().map(|card| card.id.as_str()).collect();
            return Ok(tool_error(format!(
                "Card '{}' not found. Cards in this plan: {}",
                params.card_id,
                ids.join(", ")
            )));
        };
        let mut json = card_summary_json(&state.projects, plan, card);
        if params.include_file_changes.unwrap_or(true) {
            let mut changes = serde_json::to_value(&card.file_changes).unwrap_or_default();
            if let Some(map) = changes.as_object_mut() {
                for change in map.values_mut() {
                    if let Some(change) = change.as_object_mut() {
                        change.remove("baseHash");
                        change.retain(|_, value| {
                            !(value.is_null()
                                || value == ""
                                || value.as_array().is_some_and(Vec::is_empty))
                        });
                    }
                }
            }
            json["fileChanges"] = changes;
        }
        Ok(CallToolResult::success(vec![Content::text(
            json.to_string(),
        )]))
    }

    #[tool(description = "Reorder cards by setting each card order to its index.")]
    async fn reorder_cards(
        &self,
        Parameters(params): Parameters<ReorderCardsParams>,
    ) -> Result<CallToolResult, ErrorData> {
        let mut state = self.state.write().await;
        let Some(plan) = state
            .plans
            .iter_mut()
            .find(|plan| plan.id == params.plan_id)
        else {
            return Ok(CallToolResult::error(vec![Content::text(format!(
                "Plan '{}' not found",
                params.plan_id
            ))]));
        };
        let before_plan = plan.clone();
        let mut updated = 0u32;
        for (index, card_id) in params.card_ids.iter().enumerate() {
            let card_ref = resolve_card_ref(plan, card_id);
            if let Some(card) = plan.steps.iter_mut().find(|card| card.id == card_ref) {
                card.order = index as u32;
                updated += 1;
            }
        }
        let after_plan = plan.clone();
        let snapshot_positions = state.positions.get(&params.plan_id).cloned();
        state::save_state(&state);
        append_agent_history(
            &after_plan,
            snapshot_positions.as_ref(),
            Some(&before_plan),
            Some("Reordered cards".to_string()),
        );

        Ok(CallToolResult::success(vec![Content::text(
            serde_json::json!({ "ok": true, "updated": updated }).to_string(),
        )]))
    }
}

/// Problems in a plan's graph that make it hard to run or to trust.
fn validate(plan: &Plan) -> serde_json::Value {
    use std::collections::{HashMap as Map, HashSet};
    let ids: HashSet<&str> = plan.steps.iter().map(|card| card.id.as_str()).collect();
    let title = |id: &str| {
        plan.steps
            .iter()
            .find(|card| card.id == id)
            .map(|card| card.title.clone())
            .unwrap_or_else(|| id.to_string())
    };
    let mut problems = Vec::new();

    for card in &plan.steps {
        for dep in &card.dependencies {
            if !ids.contains(dep.as_str()) {
                problems.push(serde_json::json!({
                    "kind": "missing_dependency",
                    "cards": [card.id],
                    "message": format!("\"{}\" depends on {dep}, which is not in this plan. Remove it or point it at an existing card.", card.title),
                }));
            }
        }
        if card.description.trim().len() < 20 {
            problems.push(serde_json::json!({
                "kind": "thin_description",
                "cards": [card.id],
                "message": format!("\"{}\" has almost no description. Say what to do, why, and how to verify it.", card.title),
            }));
        }
    }

    // Everything a card waits on, directly or not.
    let deps: Map<&str, Vec<&str>> = plan
        .steps
        .iter()
        .map(|card| {
            (
                card.id.as_str(),
                card.dependencies
                    .iter()
                    .map(String::as_str)
                    .filter(|id| ids.contains(id))
                    .collect(),
            )
        })
        .collect();
    let ancestors = |start: &str| {
        let mut seen = HashSet::new();
        let mut stack: Vec<&str> = deps.get(start).cloned().unwrap_or_default();
        while let Some(id) = stack.pop() {
            if seen.insert(id) {
                stack.extend(deps.get(id).cloned().unwrap_or_default());
            }
        }
        seen
    };
    let mut in_cycle = HashSet::new();
    for card in &plan.steps {
        if ancestors(&card.id).contains(card.id.as_str()) {
            in_cycle.insert(card.id.clone());
        }
    }
    if !in_cycle.is_empty() {
        let mut cards: Vec<String> = in_cycle.into_iter().collect();
        cards.sort();
        problems.push(serde_json::json!({
            "kind": "cycle",
            "cards": cards,
            "message": format!("These cards wait on each other, so none can start: {}. Remove one link.", cards.iter().map(|id| title(id)).collect::<Vec<_>>().join(", ")),
        }));
    }

    if plan.steps.len() > 1 {
        let depended: HashSet<&str> = plan
            .steps
            .iter()
            .flat_map(|card| card.dependencies.iter().map(String::as_str))
            .collect();
        for card in &plan.steps {
            if card.dependencies.is_empty() && !depended.contains(card.id.as_str()) {
                problems.push(serde_json::json!({
                    "kind": "isolated",
                    "cards": [card.id],
                    "message": format!("\"{}\" is linked to no other card. Link it if it needs or feeds another card; leave it if it is truly independent.", card.title),
                }));
            }
        }
    }

    // Two cards changing one file need an order, or one overwrites the other.
    let mut by_file: Map<&str, Vec<&str>> = Map::new();
    for card in &plan.steps {
        for path in card.file_changes.keys() {
            by_file
                .entry(path.as_str())
                .or_default()
                .push(card.id.as_str());
        }
    }
    let mut files: Vec<_> = by_file
        .into_iter()
        .filter(|(_, cards)| cards.len() > 1)
        .collect();
    files.sort();
    for (path, cards) in files {
        for (index, a) in cards.iter().enumerate() {
            for b in &cards[index + 1..] {
                if !ancestors(a).contains(b) && !ancestors(b).contains(a) {
                    problems.push(serde_json::json!({
                        "kind": "same_file_unordered",
                        "cards": [a, b],
                        "message": format!("\"{}\" and \"{}\" both change {path} with no order between them. Make one depend on the other.", title(a), title(b)),
                    }));
                }
            }
        }
    }

    let (mut intent, mut with_code) = (0, 0);
    for change in plan
        .steps
        .iter()
        .flat_map(|card| card.file_changes.values())
    {
        if change.content.is_empty() && change.hunks.is_empty() {
            intent += 1;
        } else {
            with_code += 1;
        }
    }
    let mut result = serde_json::json!({
        "ok": problems.is_empty(),
        "cards": plan.steps.len(),
        "problems": problems,
        "fileChanges": { "intent": intent, "withCode": with_code },
    });
    if let Some((waves, critical)) = plan_shape(plan) {
        let named = |ids: &[String]| ids.iter().map(|id| title(id)).collect::<Vec<_>>();
        result["waves"] =
            serde_json::json!(waves.iter().map(|wave| named(wave)).collect::<Vec<_>>());
        result["criticalPath"] = serde_json::json!(named(&critical));
    }
    result
}

/// The plan as waves of cards that can run side by side (each wave waits
/// only on earlier ones), and its longest chain of cards that must wait on
/// each other. `informs` links do not make a card wait. None with a cycle.
pub(crate) fn plan_shape(plan: &Plan) -> Option<(Vec<Vec<String>>, Vec<String>)> {
    use std::collections::HashMap as Map;
    let ids: std::collections::HashSet<&str> =
        plan.steps.iter().map(|card| card.id.as_str()).collect();
    let waits: Map<&str, Vec<&str>> = plan
        .steps
        .iter()
        .map(|card| {
            (
                card.id.as_str(),
                card.blocking_dependencies()
                    .map(String::as_str)
                    .filter(|id| ids.contains(id))
                    .collect(),
            )
        })
        .collect();
    // Depth of each card = 1 + deepest card it waits on; `via` is that card.
    let mut depth: Map<&str, usize> = Map::new();
    let mut via: Map<&str, &str> = Map::new();
    let mut ordered = plan
        .steps
        .iter()
        .map(|card| card.id.as_str())
        .collect::<Vec<_>>();
    ordered.sort_by_key(|id| plan.steps.iter().position(|card| card.id == *id));
    for _ in 0..=plan.steps.len() {
        let mut changed = false;
        for id in &ordered {
            if depth.contains_key(id) {
                continue;
            }
            let deps = &waits[id];
            if deps.iter().all(|dep| depth.contains_key(dep)) {
                let deepest = deps.iter().max_by_key(|dep| depth[*dep]);
                depth.insert(id, deepest.map_or(0, |dep| depth[dep] + 1));
                if let Some(dep) = deepest {
                    via.insert(id, dep);
                }
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    if depth.len() != plan.steps.len() {
        return None;
    }
    let levels = depth.values().copied().max().map_or(0, |max| max + 1);
    let mut waves = vec![Vec::new(); levels];
    for id in &ordered {
        waves[depth[id]].push(id.to_string());
    }
    let mut critical = Vec::new();
    let mut cursor = ordered.iter().copied().max_by_key(|id| depth[id]);
    while let Some(id) = cursor {
        critical.push(id.to_string());
        cursor = via.get(id).copied();
    }
    critical.reverse();
    Some((waves, critical))
}

fn guide_resources() -> Vec<rmcp::model::Resource> {
    use rmcp::model::{AnnotateAble, RawResource};
    GUIDES
        .iter()
        .map(|(uri, name, description, mime, _)| {
            RawResource::new(*uri, *name)
                .with_description(*description)
                .with_mime_type(*mime)
                .no_annotation()
        })
        .collect()
}

/// (uri, name, description, mime type, text)
const GUIDES: &[(&str, &str, &str, &str, &str)] = &[
    (
        "flowplan://guide/planning",
        "Planning guide",
        "How to size, write and order cards so a plan can be reviewed and run card by card.",
        "text/markdown",
        include_str!("../resources/guide/planning.md"),
    ),
    (
        "flowplan://guide/card-types",
        "Card types",
        "When to use research, planning, create, edit and test cards.",
        "text/markdown",
        include_str!("../resources/guide/card-types.md"),
    ),
    (
        "flowplan://guide/dependencies",
        "Dependencies",
        "Which links to draw between cards, and which to leave out.",
        "text/markdown",
        include_str!("../resources/guide/dependencies.md"),
    ),
    (
        "flowplan://guide/file-changes",
        "File changes",
        "Intent, snippet, diff and full: how much code to put in a card, with an example.",
        "text/markdown",
        include_str!("../resources/guide/file-changes.md"),
    ),
    (
        "flowplan://guide/feedback",
        "Feedback",
        "Answering questions and acting on directives and issues the user left on cards.",
        "text/markdown",
        include_str!("../resources/guide/feedback.md"),
    ),
    (
        "flowplan://guide/execution",
        "Running a card",
        "The start → work → verify → complete loop for running one card.",
        "text/markdown",
        crate::agents::EXECUTE_GUIDE,
    ),
    (
        "flowplan://example/plan",
        "Example plan",
        "A small, complete plan in add_cards form, to copy the shape of.",
        "application/json",
        include_str!("../resources/guide/example-plan.json"),
    ),
];

pub const INSTRUCTIONS: &str = include_str!("../resources/guide/instructions.md");

fn prompt_text(name: &str, args: &serde_json::Map<String, serde_json::Value>) -> Option<String> {
    let arg = |key: &str| {
        args.get(key)
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .trim()
            .to_string()
    };
    match name {
        "plan_task" => Some(format!(
            "Plan this task in FlowPlan: {goal}\n\n             Read flowplan://guide/planning and flowplan://example/plan first. Look at the code the task touches so the cards name real files and functions.              Then call create_plan with project_path set to the current working directory, add all cards with one add_cards call (file changes at intent level),              and run validate_plan until it reports no problems you can fix. Stop there and tell me the plan is ready; do not run any cards.",
            goal = if arg("goal").is_empty() { "(describe the goal)".to_string() } else { arg("goal") }
        )),
        "address_feedback" => Some(format!(
            "Go through the open feedback on FlowPlan plan {plan}.\n\n             Call get_all_feedback with this plan_id. For each item, read its card with get_card. Answer questions with answer_feedback.              For directives and issues, change the card (update_card or set_file_change) or explain why it is right, then acknowledge_feedback.              Finish with a short list of what you changed.",
            plan = arg("plan_id")
        )),
        "run_card" => Some(format!(
            "Run card {card} of FlowPlan plan {plan}.\n\n             Read flowplan://guide/execution, then follow it: get_card, start_card, do the work in this project, verify it, and complete_card with a handoff summary.              Run only this card.",
            plan = arg("plan_id"),
            card = arg("card_id")
        )),
        _ => None,
    }
}

#[tool_handler]
impl ServerHandler for PlannerHandler {
    fn get_info(&self) -> ServerInfo {
        ServerInfo::new(
            ServerCapabilities::builder()
                .enable_tools()
                .enable_resources()
                .enable_prompts()
                .build(),
        )
        .with_server_info(Implementation::new("flowplan", env!("CARGO_PKG_VERSION")))
        .with_instructions(INSTRUCTIONS)
    }

    async fn list_resources(
        &self,
        _request: Option<rmcp::model::PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<rmcp::model::ListResourcesResult, ErrorData> {
        Ok(rmcp::model::ListResourcesResult::with_all_items(
            guide_resources(),
        ))
    }

    async fn list_resource_templates(
        &self,
        _request: Option<rmcp::model::PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<rmcp::model::ListResourceTemplatesResult, ErrorData> {
        use rmcp::model::{AnnotateAble, RawResourceTemplate};
        Ok(rmcp::model::ListResourceTemplatesResult::with_all_items(
            vec![
                RawResourceTemplate::new("flowplan://plans/{plan_id}", "Plan")
                    .with_description("A plan with all its cards and file changes, as JSON.")
                    .with_mime_type("application/json")
                    .no_annotation(),
            ],
        ))
    }

    async fn read_resource(
        &self,
        request: rmcp::model::ReadResourceRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<rmcp::model::ReadResourceResult, ErrorData> {
        use rmcp::model::{ReadResourceResult, ResourceContents};
        let uri = request.uri;
        if let Some((_, _, _, mime, text)) = GUIDES.iter().find(|(candidate, ..)| *candidate == uri)
        {
            let mut contents = ResourceContents::text(*text, uri.clone());
            if let ResourceContents::TextResourceContents { mime_type, .. } = &mut contents {
                *mime_type = Some((*mime).to_string());
            }
            return Ok(ReadResourceResult::new(vec![contents]));
        }
        if let Some(plan_id) = uri.strip_prefix("flowplan://plans/") {
            let state = self.state.read().await;
            let plan = state
                .plans
                .iter()
                .find(|plan| plan.id == plan_id)
                .ok_or_else(|| {
                    ErrorData::resource_not_found(
                        format!("No plan with id {plan_id}. list_plans shows the ids."),
                        None,
                    )
                })?;
            // The same compact shape as get_plan, with each card's proposed
            // file changes in full.
            let cards: Vec<serde_json::Value> = ordered_cards(plan)
                .into_iter()
                .map(|card| {
                    let mut json = card_summary_json(&state.projects, plan, card);
                    if !card.file_changes.is_empty() {
                        json["fileChanges"] =
                            serde_json::to_value(&card.file_changes).unwrap_or_default();
                    }
                    json
                })
                .collect();
            let text = serde_json::json!({
                "id": plan.id,
                "title": plan.title,
                "description": plan.description,
                "projectPath": project_path_of(&state.projects, plan.project_id.as_deref()),
                "cards": cards,
            })
            .to_string();
            let mut contents = ResourceContents::text(text, uri.clone());
            if let ResourceContents::TextResourceContents { mime_type, .. } = &mut contents {
                *mime_type = Some("application/json".to_string());
            }
            return Ok(ReadResourceResult::new(vec![contents]));
        }
        Err(ErrorData::resource_not_found(
            format!("Unknown resource {uri}. resources/list shows the guides; plans are flowplan://plans/<plan_id>."),
            None,
        ))
    }

    async fn list_prompts(
        &self,
        _request: Option<rmcp::model::PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<rmcp::model::ListPromptsResult, ErrorData> {
        use rmcp::model::{Prompt, PromptArgument};
        let required = |name: &str, description: &str| {
            PromptArgument::new(name)
                .with_description(description)
                .with_required(true)
        };
        Ok(rmcp::model::ListPromptsResult::with_all_items(vec![
            Prompt::new(
                "plan_task",
                Some("Turn a task into a FlowPlan plan for the user to review."),
                Some(vec![required("goal", "What the plan should achieve.")]),
            ),
            Prompt::new(
                "address_feedback",
                Some("Answer and act on the open feedback of a plan."),
                Some(vec![required(
                    "plan_id",
                    "The plan whose feedback to handle.",
                )]),
            ),
            Prompt::new(
                "run_card",
                Some("Run one card: start, work, verify, complete."),
                Some(vec![
                    required("plan_id", "The card's plan."),
                    required("card_id", "The card to run."),
                ]),
            ),
        ]))
    }

    async fn get_prompt(
        &self,
        request: rmcp::model::GetPromptRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<rmcp::model::GetPromptResult, ErrorData> {
        use rmcp::model::{GetPromptResult, PromptMessage, PromptMessageRole};
        let args = request.arguments.unwrap_or_default();
        let text = prompt_text(&request.name, &args).ok_or_else(|| {
            ErrorData::invalid_params(
                format!(
                    "Unknown prompt {}. Use plan_task, address_feedback or run_card.",
                    request.name
                ),
                None,
            )
        })?;
        Ok(GetPromptResult::new(vec![PromptMessage::new_text(
            PromptMessageRole::User,
            text,
        )]))
    }
}

impl PlannerHandler {
    /// `create_plan`, with the chat session that asked for it (if any).
    async fn create_plan_as(
        &self,
        params: CreatePlanParams,
        created_by: Option<String>,
    ) -> Result<CallToolResult, ErrorData> {
        let mut state = self.state.write().await;
        let project_id = match resolve_plan_project(
            &mut state.projects,
            params.project_id.as_deref(),
            params.project_path.as_deref(),
            &crate::mcp_settings::load(),
        ) {
            Ok(id) => id,
            Err(message) => return Ok(CallToolResult::error(vec![Content::text(message)])),
        };
        let plan = Plan {
            id: state::gen_id("plan"),
            title: params.title,
            icon: params.icon,
            description: params.description,
            steps: Vec::new(),
            created_at: state::now_millis(),
            pinned: false,
            project_id,
            created_by,
        };
        let plan_id = plan.id.clone();
        state.plans.insert(0, plan.clone());
        state::save_state(&state);
        state::append_history_entry(
            &plan,
            state.positions.get(&plan_id),
            HistoryActor::Agent,
            Some("MCP".to_string()),
            None,
            HistorySource::Mcp,
            None,
            vec![HistoryChange {
                kind: HistoryChangeKind::PlanCreated,
                card_id: None,
                title: Some(plan.title.clone()),
                changed_fields: Vec::new(),
                dependencies_added: Vec::new(),
                dependencies_removed: Vec::new(),
                files_added: Vec::new(),
                files_removed: Vec::new(),
                file_changes_updated: Vec::new(),
                before: None,
                after: None,
            }],
            Some("Created plan".to_string()),
        );
        Ok(CallToolResult::success(vec![Content::text(
            serde_json::json!({
                "planId": plan_id,
                "projectPath": state::project_path(&state, plan.project_id.as_deref()),
            })
            .to_string(),
        )]))
    }
}

/// Turns note entries into the card's map, checking each names one of the
/// card's own dependencies.
fn collect_dependency_notes(
    entries: Vec<DependencyNoteEntry>,
    dependencies: &[String],
    resolve: impl Fn(&str) -> String,
) -> Result<HashMap<String, state::DependencyNote>, String> {
    let mut notes = HashMap::new();
    for entry in entries {
        let id = resolve(entry.card.trim());
        if !dependencies.contains(&id) {
            return Err(format!(
                "dependency_notes names '{}', which is not in this card's dependencies ({}).",
                entry.card,
                if dependencies.is_empty() {
                    "none".to_string()
                } else {
                    dependencies.join(", ")
                }
            ));
        }
        notes.insert(
            id,
            state::DependencyNote {
                kind: entry.kind.unwrap_or_default(),
                reason: entry
                    .reason
                    .unwrap_or_default()
                    .trim()
                    .chars()
                    .take(200)
                    .collect(),
            },
        );
    }
    Ok(notes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use tokio::sync::RwLock;

    fn entry(title: &str, dependencies: &[&str]) -> CardEntry {
        CardEntry {
            title: title.to_string(),
            description: String::new(),
            card_type: CardType::Edit,
            project_path: None,
            files: Vec::new(),
            dependencies: dependencies.iter().map(|d| d.to_string()).collect(),
            dependency_notes: None,
            independent: false,
            file_changes: None,
        }
    }

    #[test]
    fn validate_finds_cycles_and_unordered_files() {
        let plan: Plan = serde_json::from_value(serde_json::json!({
            "id": "p", "title": "t", "description": "", "createdAt": 0,
            "steps": [
                { "id": "a", "title": "A", "description": "Do the first thing and check it.", "type": "edit", "files": [], "dependencies": ["b"],
                  "fileChanges": { "x.ts": { "summary": "s" } } },
                { "id": "b", "title": "B", "description": "Do the second thing and check it.", "type": "edit", "files": [], "dependencies": ["a"] },
                { "id": "c", "title": "C", "description": "Do the third thing and check it.", "type": "edit", "files": [], "dependencies": ["ghost"],
                  "fileChanges": { "x.ts": { "summary": "s" } } }
            ]
        }))
        .unwrap();
        let report = validate(&plan);
        let kinds: Vec<&str> = report["problems"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p["kind"].as_str().unwrap())
            .collect();
        assert!(kinds.contains(&"cycle"));
        assert!(kinds.contains(&"missing_dependency"));
        assert!(kinds.contains(&"same_file_unordered"));
        assert_eq!(report["ok"], false);
        assert_eq!(report["fileChanges"]["intent"], 2);
    }

    #[test]
    fn guides_and_prompts_exist() {
        assert!(INSTRUCTIONS.contains("validate_plan"));
        assert!(GUIDES
            .iter()
            .all(|(_, _, _, _, text)| !text.trim().is_empty()));
        assert!(serde_json::from_str::<serde_json::Value>(include_str!(
            "../resources/guide/example-plan.json"
        ))
        .is_ok());
        let args = serde_json::Map::new();
        for name in ["plan_task", "address_feedback", "run_card"] {
            assert!(prompt_text(name, &args).is_some());
        }
    }

    fn text_of(result: &CallToolResult) -> String {
        serde_json::to_string(&result.content).unwrap()
    }

    #[tokio::test]
    async fn file_changes_merge_by_path() {
        fn change(path: &str, summary: Option<&str>, content: Option<&str>) -> FileChangeEntry {
            FileChangeEntry {
                path: path.into(),
                summary: summary.map(str::to_string),
                change_type: Some("modified".into()),
                content: content.map(str::to_string),
                hunks: None,
                rationale: None,
                old_path: None,
                language: None,
            }
        }
        let mut map = HashMap::new();
        merge_file_changes(
            &mut map,
            vec![
                change("a.rs", Some("Add flag"), None),
                change("b.ts", Some("New view"), Some("x")),
            ],
        );
        assert_eq!(map["a.rs"].level(), state::ChangeLevel::Intent);
        assert_eq!(map["a.rs"].change_type, "edit");
        assert_eq!(map["a.rs"].language, "rust");
        // Upgrading one file keeps its summary and leaves the other alone.
        merge_file_changes(&mut map, vec![change("a.rs", None, Some("fn main() {}"))]);
        assert_eq!(map["a.rs"].summary, "Add flag");
        assert_eq!(map["a.rs"].level(), state::ChangeLevel::Full);
        assert_eq!(map["b.ts"].content, "x");
    }

    #[tokio::test]
    async fn add_cards_adds_nothing_when_one_card_is_invalid() {
        let dir = std::env::temp_dir().join(format!("flowplan-tools-{}", state::gen_id("t")));
        // SAFETY: tests in this binary only ever set this variable to a temp dir.
        unsafe { std::env::set_var("FLOWPLAN_STATE_DIR", &dir) };

        let mut app = state::AppState::default();
        app.plans.push(Plan {
            id: "plan-1".into(),
            title: "T".into(),
            icon: String::new(),
            description: String::new(),
            steps: Vec::new(),
            created_at: 0,
            pinned: false,
            project_id: None,
            created_by: None,
        });
        let shared: SharedState = Arc::new(RwLock::new(app));
        let handler = PlannerHandler::new(shared.clone());

        // The second card points at a card that does not exist.
        let result = handler
            .add_cards(Parameters(AddCardsParams {
                plan_id: "plan-1".into(),
                cards: vec![entry("first", &[]), entry("second", &["missing-card"])],
            }))
            .await
            .unwrap();
        assert_eq!(result.is_error, Some(true), "{}", text_of(&result));
        assert!(
            shared.read().await.plans[0].steps.is_empty(),
            "no card may be added"
        );

        // A $N reference to a later card in the same call forms no cycle and works.
        let result = handler
            .add_cards(Parameters(AddCardsParams {
                plan_id: "plan-1".into(),
                cards: vec![entry("first", &[]), entry("second", &["$0"])],
            }))
            .await
            .unwrap();
        assert_ne!(result.is_error, Some(true), "{}", text_of(&result));
        assert_eq!(shared.read().await.plans[0].steps.len(), 2);
    }

    #[tokio::test]
    async fn create_plan_groups_plans_by_project_path() {
        let dir = std::env::temp_dir().join(format!("flowplan-proj-{}", state::gen_id("t")));
        // SAFETY: tests in this binary only ever set this variable to a temp dir.
        unsafe { std::env::set_var("FLOWPLAN_STATE_DIR", dir.join("state")) };
        let api = dir.join("api");
        std::fs::create_dir_all(&api).unwrap();
        let shared: SharedState = Arc::new(RwLock::new(state::AppState::default()));
        let handler = PlannerHandler::new(shared.clone());

        let create = |path: Option<String>| CreatePlanParams {
            title: "P".into(),
            icon: String::new(),
            description: String::new(),
            project_path: path,
            project_id: None,
        };
        let api_path = api.to_string_lossy().to_string();
        for path in [Some(api_path.clone()), Some(format!("{api_path}/")), None] {
            let result = handler.create_plan_as(create(path), None).await.unwrap();
            assert_ne!(result.is_error, Some(true), "{}", text_of(&result));
        }
        let relative = handler
            .create_plan_as(create(Some("code/api".into())), None)
            .await
            .unwrap();
        assert_eq!(relative.is_error, Some(true));

        let state = shared.read().await;
        assert_eq!(state.projects.len(), 1);
        assert_eq!(state.plans.len(), 3);
        drop(state);

        let listed = handler
            .list_plans(Parameters(ListPlansParams {
                project_path: Some(api_path),
            }))
            .await
            .unwrap();
        let content = serde_json::to_value(&listed.content[0]).unwrap();
        let listed: Vec<serde_json::Value> =
            serde_json::from_str(content["text"].as_str().unwrap()).unwrap();
        assert_eq!(listed.len(), 2);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn plan_shape_ignores_informs_links() {
        let mut plan: Plan = serde_json::from_value(serde_json::json!({
            "id": "p", "title": "P", "createdAt": 0, "updatedAt": 0,
            "steps": [
                { "id": "a", "title": "A", "type": "research", "description": "", "dependencies": [] },
                { "id": "b", "title": "B", "type": "edit", "description": "", "dependencies": ["a"] },
                { "id": "c", "title": "C", "type": "edit", "description": "", "dependencies": ["b"] },
                { "id": "d", "title": "D", "type": "test", "description": "", "dependencies": ["a"],
                  "dependencyNotes": { "a": { "kind": "informs" } } }
            ]
        }))
        .unwrap();
        let (waves, critical) = plan_shape(&plan).unwrap();
        assert_eq!(waves, vec![vec!["a", "d"], vec!["b"], vec!["c"]]);
        assert_eq!(critical, vec!["a", "b", "c"]);
        plan.steps[0].dependencies = vec!["c".into()];
        assert!(plan_shape(&plan).is_none());
    }
}
