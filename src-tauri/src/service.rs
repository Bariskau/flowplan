//! The plan mutations shared by the Tauri commands and the REST API. Each one
//! works on an already locked `AppState`; callers only lock, call and map the
//! error into their own shape.

use std::collections::HashMap;

use serde::Deserialize;

use crate::state::{
    self, AppState, Card, CardType, Feedback, FeedbackType, HistoryActor, HistoryChange,
    HistoryChangeKind, HistorySource, Plan, Position,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ServiceError {
    NotFound(String),
    BadRequest(String),
    Conflict(String),
}

impl ServiceError {
    fn not_found(message: &str) -> Self {
        Self::NotFound(message.to_string())
    }

    pub fn message(&self) -> &str {
        match self {
            Self::NotFound(message) | Self::BadRequest(message) | Self::Conflict(message) => {
                message
            }
        }
    }
}

impl std::fmt::Display for ServiceError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.message())
    }
}

impl From<ServiceError> for String {
    fn from(error: ServiceError) -> Self {
        match error {
            ServiceError::NotFound(message)
            | ServiceError::BadRequest(message)
            | ServiceError::Conflict(message) => message,
        }
    }
}

pub type ServiceResult<T> = Result<T, ServiceError>;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddCardInput {
    pub id: Option<String>,
    pub title: String,
    pub description: String,
    #[serde(rename = "type")]
    pub card_type: String,
    /// `None` = the plan's project.
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub files: Vec<String>,
    #[serde(default)]
    pub dependencies: Vec<String>,
    #[serde(default)]
    pub dependency_notes: HashMap<String, state::DependencyNote>,
    #[serde(rename = "fileChanges")]
    pub file_changes: Option<HashMap<String, state::FileChange>>,
    pub order: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCardInput {
    pub title: Option<String>,
    pub description: Option<String>,
    #[serde(rename = "type")]
    pub card_type: Option<String>,
    /// `Some("")` resets the card to the plan's project.
    pub project_id: Option<String>,
    pub files: Option<Vec<String>>,
    pub dependencies: Option<Vec<String>>,
    pub dependency_notes: Option<HashMap<String, state::DependencyNote>>,
    #[serde(rename = "fileChanges")]
    pub file_changes: Option<HashMap<String, state::FileChange>>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HistoryQuery {
    pub offset: Option<usize>,
    pub limit: Option<usize>,
}

pub struct NewFeedback {
    pub card_id: String,
    pub feedback_type: FeedbackType,
    pub text: String,
    pub owner_user_id: Option<String>,
    pub owner_username: Option<String>,
    pub owner_avatar_seed: Option<String>,
}

pub struct NewPlan {
    pub title: String,
    pub icon: String,
    pub description: String,
    pub project_id: Option<String>,
}

/// Unknown types fall back to `edit`.
pub fn parse_card_type(value: &str) -> CardType {
    match value {
        "research" => CardType::Research,
        "planning" => CardType::Planning,
        "create" => CardType::Create,
        "test" => CardType::Test,
        _ => CardType::Edit,
    }
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

/// Who made a change and how, as recorded in the plan's history.
#[derive(Debug, Clone)]
pub struct HistoryMeta {
    pub actor: HistoryActor,
    pub actor_id: Option<String>,
    pub actor_avatar_seed: Option<String>,
    pub source: HistorySource,
    pub tx_id: Option<String>,
}

impl HistoryMeta {
    /// Plan-level writes are never grouped into a client transaction.
    fn without_tx(self) -> Self {
        Self {
            tx_id: None,
            ..self
        }
    }
}

pub fn history_source(value: Option<&str>) -> HistorySource {
    match value {
        Some("undo") => HistorySource::Undo,
        Some("redo") => HistorySource::Redo,
        Some("mcp") => HistorySource::Mcp,
        Some("system") => HistorySource::System,
        _ => HistorySource::Rest,
    }
}

/// A client-made transaction id groups the writes of one step into one history
/// entry. Only short, plain ids are kept.
pub fn history_tx_id(value: Option<&str>) -> Option<String> {
    value
        .filter(|value| state::valid_id(value))
        .map(str::to_string)
}

pub fn history_actor_id(value: Option<&str>) -> Option<String> {
    value
        .map(|value| value.split_whitespace().collect::<Vec<_>>().join(" "))
        .map(|value| value.chars().take(48).collect::<String>())
        .filter(|value| !value.is_empty())
}

pub fn record_history(
    plan: &Plan,
    positions: Option<&HashMap<String, Position>>,
    meta: HistoryMeta,
    changes: Vec<HistoryChange>,
    summary: Option<String>,
) {
    state::append_history_entry(
        plan,
        positions,
        meta.actor,
        meta.actor_id,
        meta.actor_avatar_seed,
        meta.source,
        meta.tx_id,
        changes,
        summary,
    );
}

fn plan_created_change(title: &str) -> HistoryChange {
    HistoryChange {
        kind: HistoryChangeKind::PlanCreated,
        card_id: None,
        title: Some(title.to_string()),
        changed_fields: Vec::new(),
        dependencies_added: Vec::new(),
        dependencies_removed: Vec::new(),
        files_added: Vec::new(),
        files_removed: Vec::new(),
        file_changes_updated: Vec::new(),
        before: None,
        after: None,
    }
}

pub fn history_page(plan_id: &str, query: &HistoryQuery) -> serde_json::Value {
    let history = state::load_history(plan_id);
    let total = history.entries.len();
    let offset = query.offset.unwrap_or(0).min(total);
    let limit = query.limit.unwrap_or(20).clamp(1, 100);
    let end = total.saturating_sub(offset);
    let start = end.saturating_sub(limit);
    let entries = history.entries[start..end].to_vec();
    serde_json::json!({
        "planId": history.plan_id,
        "entries": entries,
        "total": total,
        "offset": offset,
        "limit": limit,
        "hasMore": start > 0,
        "hasPrevious": offset > 0,
    })
}

pub fn clear_history(plan_id: &str) {
    state::delete_history(plan_id);
}

// ---------------------------------------------------------------------------
// Feedback
// ---------------------------------------------------------------------------

fn find_feedback<'a>(s: &'a mut AppState, id: &str) -> ServiceResult<&'a mut Feedback> {
    s.feedbacks
        .iter_mut()
        .find(|feedback| feedback.id == id)
        .ok_or_else(|| ServiceError::not_found("Feedback not found"))
}

pub fn add_feedback(s: &mut AppState, input: NewFeedback) -> String {
    let feedback = Feedback {
        id: state::gen_id("fb"),
        card_id: input.card_id,
        feedback_type: input.feedback_type,
        text: input.text,
        answer: None,
        timestamp: state::now_millis(),
        read: false,
        owner_user_id: input.owner_user_id.unwrap_or_default(),
        owner_username: input.owner_username.unwrap_or_default(),
        owner_avatar_seed: input.owner_avatar_seed.unwrap_or_default(),
        resolved: false,
        sent_to_agent: false,
        replies: Vec::new(),
    };
    let id = feedback.id.clone();
    s.feedbacks.push(feedback);
    state::save_state(s);
    id
}

pub fn answer_feedback(s: &mut AppState, id: &str, answer: String) -> ServiceResult<()> {
    find_feedback(s, id)?.add_agent_answer(answer);
    state::save_state(s);
    Ok(())
}

/// The person's follow-up in a feedback thread.
pub fn reply_feedback(s: &mut AppState, id: &str, text: String) -> ServiceResult<()> {
    if text.trim().is_empty() {
        return Err(ServiceError::BadRequest("Reply is empty".to_string()));
    }
    find_feedback(s, id)?.add_user_reply(text);
    state::save_state(s);
    Ok(())
}

/// Marks feedback resolved (or open again), or as typed into a live agent.
pub fn update_feedback(
    s: &mut AppState,
    id: &str,
    resolved: Option<bool>,
    sent_to_agent: Option<bool>,
) -> ServiceResult<()> {
    let feedback = find_feedback(s, id)?;
    if let Some(resolved) = resolved {
        feedback.resolved = resolved;
    }
    if let Some(sent) = sent_to_agent {
        feedback.sent_to_agent = sent;
    }
    state::save_state(s);
    Ok(())
}

pub fn delete_feedback(s: &mut AppState, id: &str) -> ServiceResult<()> {
    let before = s.feedbacks.len();
    s.feedbacks.retain(|feedback| feedback.id != id);
    if s.feedbacks.len() == before {
        return Err(ServiceError::not_found("Feedback not found"));
    }
    state::save_state(s);
    Ok(())
}

// ---------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------

fn plan_index(s: &AppState, plan_id: &str) -> ServiceResult<usize> {
    s.plans
        .iter()
        .position(|plan| plan.id == plan_id)
        .ok_or_else(|| ServiceError::not_found("Plan not found"))
}

pub fn create_plan(s: &mut AppState, input: NewPlan, meta: HistoryMeta) -> ServiceResult<String> {
    let project_id = input.project_id.filter(|id| !id.is_empty());
    if let Some(id) = &project_id {
        if !s.projects.iter().any(|project| &project.id == id) {
            return Err(ServiceError::not_found("Project not found"));
        }
    }
    let plan = Plan {
        id: state::gen_id("plan"),
        title: input.title,
        icon: input.icon,
        description: input.description,
        steps: Vec::new(),
        created_at: state::now_millis(),
        pinned: false,
        project_id,
        created_by: None,
    };
    let id = plan.id.clone();
    s.plans.insert(0, plan.clone());
    state::save_state(s);
    record_history(
        &plan,
        s.positions.get(&id),
        meta.without_tx(),
        vec![plan_created_change(&plan.title)],
        Some("Created plan".to_string()),
    );
    Ok(id)
}

/// Gives every card a fresh id and points dependencies (and their notes) at
/// the new ids. Returns the old-to-new id map.
fn reassign_card_ids(cards: &mut [Card]) -> HashMap<String, String> {
    let id_map: HashMap<String, String> = cards
        .iter()
        .map(|card| (card.id.clone(), state::gen_id("card")))
        .collect();
    let remap = |id: String| id_map.get(&id).cloned().unwrap_or(id);
    for card in cards.iter_mut() {
        if let Some(new_id) = id_map.get(&card.id) {
            card.id = new_id.clone();
        }
        card.dependencies = std::mem::take(&mut card.dependencies)
            .into_iter()
            .map(remap)
            .collect();
        card.dependency_notes = std::mem::take(&mut card.dependency_notes)
            .into_iter()
            .map(|(id, note)| (remap(id), note))
            .collect();
    }
    id_map
}

/// Stores a plan from a file under fresh ids. Returns `(id, title)`.
pub fn import_plan(
    s: &mut AppState,
    mut plan: Plan,
    project_id: Option<String>,
    meta: HistoryMeta,
) -> (String, String) {
    state::adopt_foreign_plan(s, &mut plan, project_id);
    plan.id = state::gen_id("plan");
    plan.created_at = state::now_millis();
    reassign_card_ids(&mut plan.steps);
    let id = plan.id.clone();
    let title = plan.title.clone();
    s.plans.insert(0, plan.clone());
    state::save_state(s);
    let changes = state::build_history_changes(None, &plan);
    record_history(
        &plan,
        s.positions.get(&id),
        meta.without_tx(),
        changes,
        Some("Imported plan".to_string()),
    );
    (id, title)
}

fn fork_plan_snapshot(
    source_plan: &Plan,
    source_positions: Option<&HashMap<String, Position>>,
    title: Option<String>,
) -> (Plan, HashMap<String, Position>) {
    let next_title = title
        .map(|value| value.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| format!("{} local copy", source_plan.title));

    let mut next_steps: Vec<Card> = source_plan
        .steps
        .iter()
        .map(|card| Card {
            legacy_repo: String::new(),
            run: Default::default(),
            run_history: Vec::new(),
            ..card.clone()
        })
        .collect();
    let card_id_map = reassign_card_ids(&mut next_steps);

    let next_positions = source_positions
        .map(|positions| {
            positions
                .iter()
                .filter_map(|(card_id, position)| {
                    card_id_map
                        .get(card_id)
                        .map(|next_card_id| (next_card_id.clone(), position.clone()))
                })
                .collect::<HashMap<_, _>>()
        })
        .unwrap_or_default();

    (
        Plan {
            id: state::gen_id("plan"),
            title: next_title,
            icon: source_plan.icon.clone(),
            description: source_plan.description.clone(),
            steps: next_steps,
            created_at: state::now_millis(),
            pinned: false,
            project_id: source_plan.project_id.clone(),
            created_by: None,
        },
        next_positions,
    )
}

/// Saves a local copy of a plan under fresh ids. Returns `(id, title)`.
pub fn fork_plan(
    s: &mut AppState,
    plan_id: &str,
    title: Option<String>,
    meta: HistoryMeta,
) -> ServiceResult<(String, String)> {
    let source_plan = s.plans[plan_index(s, plan_id)?].clone();
    let (forked_plan, forked_positions) =
        fork_plan_snapshot(&source_plan, s.positions.get(plan_id), title);
    let forked_plan_id = forked_plan.id.clone();
    let forked_plan_title = forked_plan.title.clone();
    s.plans.insert(0, forked_plan.clone());
    s.positions.insert(forked_plan_id.clone(), forked_positions);
    state::save_state(s);
    record_history(
        &forked_plan,
        s.positions.get(&forked_plan_id),
        meta.without_tx(),
        vec![plan_created_change(&forked_plan_title)],
        Some("Saved local copy".to_string()),
    );
    Ok((forked_plan_id, forked_plan_title))
}

pub fn save_positions(
    s: &mut AppState,
    plan_id: &str,
    positions: HashMap<String, Position>,
) -> ServiceResult<()> {
    plan_index(s, plan_id)?;
    s.positions.insert(plan_id.to_string(), positions);
    state::save_state(s);
    Ok(())
}

pub fn delete_plan(s: &mut AppState, plan_id: &str) -> ServiceResult<()> {
    plan_index(s, plan_id)?;
    s.plans.retain(|plan| plan.id != plan_id);
    s.positions.remove(plan_id);
    state::prune_orphan_feedback(s);
    state::save_state(s);
    state::delete_history(plan_id);
    Ok(())
}

/// Flips the pin and returns the new value.
pub fn toggle_pin(s: &mut AppState, plan_id: &str) -> ServiceResult<bool> {
    let index = plan_index(s, plan_id)?;
    let plan = &mut s.plans[index];
    plan.pinned = !plan.pinned;
    let pinned = plan.pinned;
    state::save_state(s);
    Ok(pinned)
}

// ---------------------------------------------------------------------------
// Cards
// ---------------------------------------------------------------------------

/// Rejects a card edit that breaks the plan's dependency graph. A plan that was
/// already broken (an old import, say) is not held against an unrelated edit:
/// then only the edited card's own dependencies are checked.
fn check_dependencies(before: &[Card], after: &[Card], card_id: &str) -> ServiceResult<()> {
    let Err(message) = state::validate_dependencies(after) else {
        return Ok(());
    };
    if state::validate_dependencies(before).is_ok() {
        return Err(ServiceError::BadRequest(message));
    }
    let Some(card) = after.iter().find(|card| card.id == card_id) else {
        return Ok(());
    };
    for dependency in &card.dependencies {
        if dependency == &card.id {
            return Err(ServiceError::BadRequest(format!(
                "Card '{}' cannot depend on itself.",
                card.title
            )));
        }
        if !after.iter().any(|other| &other.id == dependency) {
            return Err(ServiceError::BadRequest(format!(
                "Card '{}' depends on '{}', which is not a card in this plan.",
                card.title, dependency
            )));
        }
    }
    Ok(())
}

/// Replaces the plan at `index` with `after`, saves, and records the change.
fn commit_card_change(
    s: &mut AppState,
    index: usize,
    before: &Plan,
    after: Plan,
    meta: HistoryMeta,
    summary: Option<String>,
) {
    s.plans[index] = after;
    let after = &s.plans[index];
    state::save_state(s);
    let changes = state::build_history_changes(Some(before), after);
    record_history(after, s.positions.get(&after.id), meta, changes, summary);
}

/// Returns the new card's id.
pub fn add_card(
    s: &mut AppState,
    plan_id: &str,
    input: AddCardInput,
    meta: HistoryMeta,
) -> ServiceResult<String> {
    let index = plan_index(s, plan_id)?;
    let before_plan = s.plans[index].clone();
    let card_project = state::card_project_choice(
        &s.projects,
        before_plan.project_id.as_deref(),
        input.project_id,
    )
    .map_err(ServiceError::BadRequest)?;
    let next_order = before_plan.steps.len() as u32;
    let card = Card {
        id: input.id.unwrap_or_else(|| state::gen_id("card")),
        title: input.title,
        description: input.description,
        card_type: parse_card_type(&input.card_type),
        project_id: card_project,
        legacy_repo: String::new(),
        run: Default::default(),
        run_history: Vec::new(),
        files: input.files,
        dependencies: input.dependencies,
        dependency_notes: input.dependency_notes,
        file_changes: input.file_changes.unwrap_or_default(),
        order: input.order.unwrap_or(next_order),
    };
    if before_plan
        .steps
        .iter()
        .any(|existing| existing.id == card.id)
    {
        return Err(ServiceError::Conflict("Card already exists".to_string()));
    }
    let id = card.id.clone();
    let mut after_plan = before_plan.clone();
    after_plan.steps.push(card);
    check_dependencies(&before_plan.steps, &after_plan.steps, &id)?;
    commit_card_change(s, index, &before_plan, after_plan, meta, None);
    Ok(id)
}

pub fn update_card(
    s: &mut AppState,
    plan_id: &str,
    card_id: &str,
    updates: UpdateCardInput,
    meta: HistoryMeta,
) -> ServiceResult<()> {
    let index = plan_index(s, plan_id)?;
    let before_plan = s.plans[index].clone();
    let mut after_plan = before_plan.clone();
    let Some(card) = after_plan.steps.iter_mut().find(|card| card.id == card_id) else {
        return Err(ServiceError::not_found("Card not found"));
    };
    if let Some(value) = updates.title {
        card.title = value;
    }
    if let Some(value) = updates.description {
        card.description = value;
    }
    if let Some(value) = updates.card_type {
        card.card_type = parse_card_type(&value);
    }
    if let Some(value) = updates.project_id {
        card.project_id =
            state::card_project_choice(&s.projects, before_plan.project_id.as_deref(), Some(value))
                .map_err(ServiceError::BadRequest)?;
    }
    if let Some(value) = updates.files {
        card.files = value;
    }
    if let Some(value) = updates.dependencies {
        card.dependencies = value;
    }
    if let Some(value) = updates.dependency_notes {
        card.dependency_notes = value;
    }
    card.prune_dependency_notes();
    if let Some(value) = updates.file_changes {
        card.file_changes = value;
    }
    check_dependencies(&before_plan.steps, &after_plan.steps, card_id)?;
    commit_card_change(s, index, &before_plan, after_plan, meta, None);
    Ok(())
}

pub fn delete_card(
    s: &mut AppState,
    plan_id: &str,
    card_id: &str,
    meta: HistoryMeta,
) -> ServiceResult<()> {
    let index = plan_index(s, plan_id)?;
    let before_plan = s.plans[index].clone();
    let Some(removed_title) = before_plan
        .steps
        .iter()
        .find(|card| card.id == card_id)
        .map(|card| card.title.clone())
    else {
        return Err(ServiceError::not_found("Card not found"));
    };
    let mut after_plan = before_plan.clone();
    after_plan.steps.retain(|card| card.id != card_id);
    for card in &mut after_plan.steps {
        card.dependencies.retain(|dependency| dependency != card_id);
    }
    if let Some(plan_positions) = s.positions.get_mut(plan_id) {
        plan_positions.remove(card_id);
    }
    s.feedbacks.retain(|feedback| feedback.card_id != card_id);
    commit_card_change(
        s,
        index,
        &before_plan,
        after_plan,
        meta,
        Some(format!("Removed card: {removed_title}")),
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn card_types_parse_with_edit_fallback() {
        assert_eq!(parse_card_type("research"), CardType::Research);
        assert_eq!(parse_card_type("planning"), CardType::Planning);
        assert_eq!(parse_card_type("create"), CardType::Create);
        assert_eq!(parse_card_type("test"), CardType::Test);
        assert_eq!(parse_card_type("edit"), CardType::Edit);
        assert_eq!(parse_card_type("whatever"), CardType::Edit);
    }

    #[test]
    fn dependency_check_rejects_cycles_and_missing_cards() {
        let before = vec![card("a", &[]), card("b", &["a"])];
        let cycle = vec![card("a", &["b"]), card("b", &["a"])];
        assert!(matches!(
            check_dependencies(&before, &cycle, "a"),
            Err(ServiceError::BadRequest(_))
        ));
        let missing = vec![card("a", &["nope"]), card("b", &["a"])];
        assert!(matches!(
            check_dependencies(&before, &missing, "a"),
            Err(ServiceError::BadRequest(_))
        ));
        let fine = vec![card("a", &[]), card("b", &["a"]), card("c", &["b"])];
        assert!(check_dependencies(&before, &fine, "c").is_ok());
    }

    #[test]
    fn already_broken_plan_only_checks_the_edited_card() {
        let before = vec![card("a", &["gone"]), card("b", &[])];
        let after = vec![card("a", &["gone"]), card("b", &["a"])];
        assert!(check_dependencies(&before, &after, "b").is_ok());
        let bad = vec![card("a", &["gone"]), card("b", &["missing"])];
        assert!(check_dependencies(&before, &bad, "b").is_err());
    }

    #[test]
    fn reassigned_ids_remap_dependencies_and_notes() {
        let mut a = card("a", &[]);
        let mut b = card("b", &["a", "outside"]);
        b.dependency_notes
            .insert("a".to_string(), state::DependencyNote::default());
        a.order = 0;
        let mut cards = vec![a, b];
        let map = reassign_card_ids(&mut cards);
        let new_a = &map["a"];
        assert_eq!(&cards[0].id, new_a);
        assert_eq!(
            cards[1].dependencies,
            vec![new_a.clone(), "outside".to_string()]
        );
        assert!(cards[1].dependency_notes.contains_key(new_a));
    }
}
