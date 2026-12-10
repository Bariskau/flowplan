use std::collections::HashMap;

use tauri::State as TauriState;

use crate::service::{self, HistoryMeta, NewFeedback, NewPlan, ServiceError};
use crate::service::{AddCardInput, HistoryQuery, UpdateCardInput};
use crate::state::{
    self, AppState, Feedback, FeedbackType, HistoryActor, Plan, Position, SharedState,
};

fn history_actor_avatar_seed(actor_avatar_seed: Option<String>) -> Option<String> {
    actor_avatar_seed
        .map(|value| value.split_whitespace().collect::<Vec<_>>().join(" "))
        .map(|value| value.chars().take(96).collect::<String>())
        .filter(|value| !value.is_empty())
}

/// History metadata for a write made from this window's UI.
fn ui_history(
    source: Option<String>,
    actor_id: Option<String>,
    actor_avatar_seed: Option<String>,
    tx_id: Option<String>,
) -> HistoryMeta {
    HistoryMeta {
        actor: HistoryActor::Ui,
        actor_id: service::history_actor_id(actor_id.as_deref()),
        actor_avatar_seed: history_actor_avatar_seed(actor_avatar_seed),
        source: service::history_source(source.as_deref()),
        tx_id: service::history_tx_id(tx_id.as_deref()),
    }
}

fn ok() -> serde_json::Value {
    serde_json::json!({ "ok": true })
}

#[tauri::command]
pub fn take_startup_warning() -> Option<String> {
    state::take_startup_warning()
}

#[tauri::command]
pub async fn get_app_state(st: TauriState<'_, SharedState>) -> Result<AppState, String> {
    Ok(st.read().await.clone())
}

#[tauri::command]
pub async fn add_feedback(
    st: TauriState<'_, SharedState>,
    card_id: String,
    feedback_type: FeedbackType,
    text: String,
    owner_user_id: Option<String>,
    owner_username: Option<String>,
    owner_avatar_seed: Option<String>,
) -> Result<serde_json::Value, String> {
    let mut s = st.write().await;
    let id = service::add_feedback(
        &mut s,
        NewFeedback {
            card_id,
            feedback_type,
            text,
            owner_user_id,
            owner_username,
            owner_avatar_seed,
        },
    );
    Ok(serde_json::json!({ "id": id }))
}

/// Marks feedback resolved (or open again), or as typed into a live agent.
#[tauri::command]
pub async fn update_feedback(
    st: TauriState<'_, SharedState>,
    id: String,
    resolved: Option<bool>,
    sent_to_agent: Option<bool>,
) -> Result<serde_json::Value, String> {
    let mut s = st.write().await;
    service::update_feedback(&mut s, &id, resolved, sent_to_agent)?;
    Ok(ok())
}

/// The person's follow-up in a feedback thread.
#[tauri::command]
pub async fn reply_feedback(
    st: TauriState<'_, SharedState>,
    id: String,
    text: String,
) -> Result<serde_json::Value, String> {
    let mut s = st.write().await;
    service::reply_feedback(&mut s, &id, text)?;
    Ok(ok())
}

#[tauri::command]
pub async fn delete_feedback(
    st: TauriState<'_, SharedState>,
    id: String,
) -> Result<serde_json::Value, String> {
    let mut s = st.write().await;
    // Deleting feedback that is already gone is not an error for the UI.
    match service::delete_feedback(&mut s, &id) {
        Ok(()) | Err(ServiceError::NotFound(_)) => Ok(ok()),
        Err(error) => Err(error.into()),
    }
}

#[tauri::command]
pub async fn create_plan(
    st: TauriState<'_, SharedState>,
    title: String,
    icon: String,
    description: String,
    project_id: Option<String>,
    actor_id: Option<String>,
    actor_avatar_seed: Option<String>,
) -> Result<serde_json::Value, String> {
    let mut s = st.write().await;
    let id = service::create_plan(
        &mut s,
        NewPlan {
            title,
            icon,
            description,
            project_id,
        },
        ui_history(None, actor_id, actor_avatar_seed, None),
    )?;
    Ok(serde_json::json!({ "id": id }))
}

#[tauri::command]
pub async fn import_plan(
    st: TauriState<'_, SharedState>,
    plan: Plan,
    project_id: Option<String>,
    actor_id: Option<String>,
    actor_avatar_seed: Option<String>,
) -> Result<serde_json::Value, String> {
    let mut s = st.write().await;
    let (id, title) = service::import_plan(
        &mut s,
        plan,
        project_id,
        ui_history(None, actor_id, actor_avatar_seed, None),
    );
    Ok(serde_json::json!({ "id": id, "title": title }))
}

#[tauri::command]
pub async fn save_positions(
    st: TauriState<'_, SharedState>,
    plan_id: String,
    positions: HashMap<String, Position>,
) -> Result<serde_json::Value, String> {
    let mut s = st.write().await;
    service::save_positions(&mut s, &plan_id, positions)?;
    Ok(ok())
}

#[tauri::command]
pub async fn delete_plan(
    st: TauriState<'_, SharedState>,
    plan_id: String,
) -> Result<serde_json::Value, String> {
    let mut s = st.write().await;
    service::delete_plan(&mut s, &plan_id)?;
    Ok(ok())
}

#[tauri::command]
pub async fn fork_plan(
    st: TauriState<'_, SharedState>,
    plan_id: String,
    title: Option<String>,
    actor_id: Option<String>,
    actor_avatar_seed: Option<String>,
) -> Result<serde_json::Value, String> {
    let mut s = st.write().await;
    let (id, title) = service::fork_plan(
        &mut s,
        &plan_id,
        title,
        ui_history(None, actor_id, actor_avatar_seed, None),
    )?;
    Ok(serde_json::json!({ "id": id, "title": title }))
}

#[tauri::command]
pub async fn toggle_pin(
    st: TauriState<'_, SharedState>,
    plan_id: String,
) -> Result<serde_json::Value, String> {
    let mut s = st.write().await;
    let pinned = service::toggle_pin(&mut s, &plan_id)?;
    Ok(serde_json::json!({ "ok": true, "pinned": pinned }))
}

#[tauri::command]
pub async fn fetch_history(
    st: TauriState<'_, SharedState>,
    plan_id: String,
    query: Option<HistoryQuery>,
) -> Result<serde_json::Value, String> {
    // History files are written under the state lock; read under it too.
    let _guard = st.read().await;
    Ok(service::history_page(&plan_id, &query.unwrap_or_default()))
}

#[tauri::command]
pub async fn clear_history(
    st: TauriState<'_, SharedState>,
    plan_id: String,
) -> Result<serde_json::Value, String> {
    let _guard = st.write().await;
    service::clear_history(&plan_id);
    Ok(ok())
}

#[tauri::command]
pub async fn add_card(
    st: TauriState<'_, SharedState>,
    plan_id: String,
    card: AddCardInput,
    source: Option<String>,
    actor_id: Option<String>,
    actor_avatar_seed: Option<String>,
    tx_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let mut s = st.write().await;
    let meta = ui_history(source, actor_id, actor_avatar_seed, tx_id);
    let id = service::add_card(&mut s, &plan_id, card, meta)?;
    Ok(serde_json::json!({ "id": id }))
}

#[tauri::command]
pub async fn update_card(
    st: TauriState<'_, SharedState>,
    plan_id: String,
    card_id: String,
    updates: UpdateCardInput,
    source: Option<String>,
    actor_id: Option<String>,
    actor_avatar_seed: Option<String>,
    tx_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let mut s = st.write().await;
    let meta = ui_history(source, actor_id, actor_avatar_seed, tx_id);
    service::update_card(&mut s, &plan_id, &card_id, updates, meta)?;
    Ok(ok())
}

#[tauri::command]
pub async fn delete_card(
    st: TauriState<'_, SharedState>,
    plan_id: String,
    card_id: String,
    source: Option<String>,
    actor_id: Option<String>,
    actor_avatar_seed: Option<String>,
    tx_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let mut s = st.write().await;
    let meta = ui_history(source, actor_id, actor_avatar_seed, tx_id);
    service::delete_card(&mut s, &plan_id, &card_id, meta)?;
    Ok(ok())
}

#[tauri::command]
pub async fn apply_peer_snapshot(
    st: TauriState<'_, SharedState>,
    expected_plan_id: String,
    plan: Plan,
    positions: HashMap<String, Position>,
    feedbacks: Vec<Feedback>,
    actor_id: Option<String>,
    actor_avatar_seed: Option<String>,
    record_history: Option<bool>,
) -> Result<serde_json::Value, String> {
    // A peer controls the whole snapshot, so it must only ever touch the plan of
    // the room it belongs to, and every id must be safe to use as a key or file name.
    if plan.id != expected_plan_id {
        return Err("Peer snapshot is for a different plan than the room".to_string());
    }
    if !state::valid_id(&plan.id) || plan.steps.iter().any(|card| !state::valid_id(&card.id)) {
        return Err("Peer snapshot contains invalid ids".to_string());
    }
    let card_ids: std::collections::HashSet<&str> =
        plan.steps.iter().map(|card| card.id.as_str()).collect();
    let feedbacks: Vec<Feedback> = feedbacks
        .into_iter()
        .filter(|feedback| {
            state::valid_id(&feedback.id) && card_ids.contains(feedback.card_id.as_str())
        })
        .collect();
    let positions: HashMap<String, Position> = positions
        .into_iter()
        .filter(|(card_id, position)| {
            card_ids.contains(card_id.as_str()) && position.x.is_finite() && position.y.is_finite()
        })
        .collect();
    let mut s = st.write().await;
    let before_plan = s
        .plans
        .iter()
        .find(|candidate| candidate.id == plan.id)
        .cloned();
    // Project folders are machine-local: keep this machine's assignment.
    let mut plan = plan;
    let local_project = before_plan
        .as_ref()
        .and_then(|previous| previous.project_id.clone());
    state::adopt_foreign_plan(&mut s, &mut plan, local_project);
    if let Some(previous) = &before_plan {
        state::merge_peer_runs(&mut plan, previous);
    }
    match s.plans.iter_mut().find(|candidate| candidate.id == plan.id) {
        Some(existing) => *existing = plan.clone(),
        None => s.plans.insert(0, plan.clone()),
    }
    let plan_card_ids: std::collections::HashSet<String> = plan
        .steps
        .iter()
        .map(|card| card.id.clone())
        .chain(
            before_plan
                .as_ref()
                .into_iter()
                .flat_map(|previous| previous.steps.iter().map(|card| card.id.clone())),
        )
        .collect();
    s.feedbacks
        .retain(|feedback| !plan_card_ids.contains(&feedback.card_id));
    s.feedbacks.extend(feedbacks);
    s.positions.insert(plan.id.clone(), positions);
    if record_history.unwrap_or(true) {
        let changes = state::build_history_changes(before_plan.as_ref(), &plan);
        state::save_state(&s);
        let meta = HistoryMeta {
            actor: HistoryActor::Collab,
            ..ui_history(None, actor_id, actor_avatar_seed, None)
        };
        service::record_history(&plan, s.positions.get(&plan.id), meta, changes, None);
    } else {
        state::save_state(&s);
    }
    Ok(serde_json::json!({ "ok": true }))
}
