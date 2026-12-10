use axum::{
    extract::{Path, Query, Request, State as AxumState},
    http::{header, HeaderMap, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use rmcp::transport::streamable_http_server::{
    session::local::LocalSessionManager, StreamableHttpServerConfig, StreamableHttpService,
};
use serde::Deserialize;
use std::{collections::HashMap, sync::Arc};
use tokio_util::sync::CancellationToken;
use tower_http::cors::CorsLayer;

use crate::{
    commands::{AddCardInput, HistoryQuery, UpdateCardInput},
    state::{
        self, Card, CardType, Feedback, FeedbackType, HistoryActor, HistoryChange,
        HistoryChangeKind, HistorySource, Plan, Position, SharedState,
    },
    tools::PlannerHandler,
};

type ApiError = (StatusCode, Json<serde_json::Value>);
type ApiResult = Result<Json<serde_json::Value>, ApiError>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FeedbackInput {
    card_id: String,
    #[serde(rename = "type")]
    feedback_type: FeedbackType,
    text: String,
    owner_user_id: Option<String>,
    owner_username: Option<String>,
    owner_avatar_seed: Option<String>,
}

#[derive(Deserialize)]
struct AnswerInput {
    answer: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreatePlanInput {
    title: String,
    icon: String,
    description: String,
    #[serde(default)]
    project_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ForkPlanInput {
    title: Option<String>,
}

fn json_error(status: StatusCode, message: impl Into<String>) -> ApiError {
    (status, Json(serde_json::json!({ "error": message.into() })))
}

fn header_str<'a>(headers: &'a HeaderMap, name: &'static str) -> Option<&'a str> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

fn history_source_from_headers(headers: &HeaderMap) -> HistorySource {
    match header_str(headers, "X-Flowplan-Source") {
        Some("undo") => HistorySource::Undo,
        Some("redo") => HistorySource::Redo,
        Some("mcp") => HistorySource::Mcp,
        Some("system") => HistorySource::System,
        _ => HistorySource::Rest,
    }
}

/// Groups the writes of one step (an undo, say) into one history entry.
fn history_tx_id_from_headers(headers: &HeaderMap) -> Option<String> {
    header_str(headers, "X-Flowplan-Tx")
        .filter(|value| state::valid_id(value))
        .map(str::to_string)
}

fn history_actor_id_from_headers(headers: &HeaderMap) -> Option<String> {
    header_str(headers, "X-Flowplan-Actor")
        .map(|value| value.split_whitespace().collect::<Vec<_>>().join(" "))
        .map(|value| value.chars().take(48).collect::<String>())
        .filter(|value| !value.is_empty())
}

fn history_actor_avatar_seed_from_headers(headers: &HeaderMap) -> Option<String> {
    header_str(headers, "X-Flowplan-Avatar")
        .map(|value| value.chars().take(96).collect::<String>())
        .filter(|value| !value.is_empty())
}

fn parse_card_type(value: &str) -> CardType {
    match value {
        "research" => CardType::Research,
        "planning" => CardType::Planning,
        "create" => CardType::Create,
        "test" => CardType::Test,
        _ => CardType::Edit,
    }
}

pub const SERVER_PORT: u16 = 3100;

/// Browser origins that may call this server: the app's own webview and the
/// local dev servers. Agents (CLI MCP clients) send no Origin at all.
const ALLOWED_ORIGINS: &[&str] = &[
    "http://localhost:1420",
    "http://localhost:5173",
    "http://localhost:3100",
    "http://127.0.0.1:1420",
    "http://127.0.0.1:5173",
    "http://127.0.0.1:3100",
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
];

fn is_allowed_host(host: &str) -> bool {
    let port = SERVER_PORT.to_string();
    let Some((name, host_port)) = host.rsplit_once(':') else {
        return false;
    };
    host_port == port && matches!(name, "127.0.0.1" | "localhost" | "[::1]")
}

/// Binding to 127.0.0.1 is not enough on its own: a web page can point its own
/// domain at 127.0.0.1 (DNS rebinding) or send simple cross-site POSTs. So every
/// request must name this server in `Host`, and a browser request must come from
/// one of our own origins.
async fn guard_local_requests(request: Request, next: Next) -> Response {
    let headers = request.headers();
    let host_ok = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .is_some_and(is_allowed_host);
    if !host_ok {
        return json_error(StatusCode::FORBIDDEN, "Host not allowed").into_response();
    }
    if let Some(origin) = headers.get(header::ORIGIN) {
        let origin_ok = origin
            .to_str()
            .is_ok_and(|origin| ALLOWED_ORIGINS.contains(&origin));
        if !origin_ok {
            return json_error(StatusCode::FORBIDDEN, "Origin not allowed").into_response();
        }
    }
    next.run(request).await
}

/// Binds the server port synchronously, so a busy port is known before the UI
/// asks for startup warnings.
pub fn bind_listener() -> std::io::Result<std::net::TcpListener> {
    let listener = std::net::TcpListener::bind(("127.0.0.1", SERVER_PORT))?;
    listener.set_nonblocking(true)?;
    Ok(listener)
}

pub async fn run_server(
    shared: SharedState,
    listener: std::net::TcpListener,
    ct: CancellationToken,
) -> anyhow::Result<()> {
    let session_manager = Arc::new(LocalSessionManager::default());
    let mcp_state = shared.clone();
    let mcp_service = StreamableHttpService::new(
        move || Ok(PlannerHandler::new(mcp_state.clone())),
        session_manager,
        StreamableHttpServerConfig::default(),
    );

    let cors = CorsLayer::new()
        .allow_origin(
            ALLOWED_ORIGINS
                .iter()
                .map(|origin| origin.parse().expect("valid origin"))
                .collect::<Vec<http::HeaderValue>>(),
        )
        .allow_methods([Method::GET, Method::POST, Method::DELETE, Method::OPTIONS])
        .allow_headers(tower_http::cors::Any);

    let app = Router::new()
        .route("/health", get(health))
        .route("/api/state", get(get_state))
        .route("/api/feedback", post(add_feedback))
        .route("/api/feedback/{id}/answer", post(answer_feedback))
        .route("/api/feedback/{id}/reply", post(reply_feedback))
        .route(
            "/api/feedback/{id}",
            delete(delete_feedback).patch(update_feedback),
        )
        .route("/api/plans/create", post(create_plan_rest))
        .route("/api/plans/import", post(import_plan))
        .route("/api/plans/{plan_id}/fork", post(fork_plan_rest))
        .route("/api/plans/{plan_id}/positions", post(save_positions))
        .route("/api/plans/{plan_id}/cards", post(add_card_rest))
        .route(
            "/api/plans/{plan_id}/cards/{card_id}",
            post(update_card_rest).delete(delete_card_rest),
        )
        .route("/api/plans/{plan_id}", delete(delete_plan))
        .route("/api/plans/{plan_id}/pin", post(toggle_pin))
        .route(
            "/api/plans/{plan_id}/history",
            get(get_history).delete(clear_history),
        )
        .with_state(shared)
        .nest_service("/mcp", mcp_service)
        .layer(cors)
        .layer(middleware::from_fn(guard_local_requests));

    let listener = tokio::net::TcpListener::from_std(listener)?;
    println!("[flowplan] MCP server on http://127.0.0.1:3100/mcp");
    println!("[flowplan] UI API on http://127.0.0.1:3100/api/state");

    axum::serve(listener, app)
        .with_graceful_shutdown(async move { ct.cancelled().await })
        .await?;

    Ok(())
}

async fn health() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "ok": true }))
}

async fn get_state(AxumState(st): AxumState<SharedState>) -> Json<serde_json::Value> {
    let state = st.read().await;
    Json(serde_json::to_value(&*state).unwrap_or_default())
}

async fn add_feedback(
    AxumState(st): AxumState<SharedState>,
    Json(input): Json<FeedbackInput>,
) -> ApiResult {
    let mut state = st.write().await;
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
    state.feedbacks.push(feedback);
    state::save_state(&state);
    Ok(Json(serde_json::json!({ "id": id })))
}

async fn answer_feedback(
    AxumState(st): AxumState<SharedState>,
    Path(id): Path<String>,
    Json(input): Json<AnswerInput>,
) -> ApiResult {
    let mut state = st.write().await;
    let Some(feedback) = state
        .feedbacks
        .iter_mut()
        .find(|feedback| feedback.id == id)
    else {
        return Err(json_error(StatusCode::NOT_FOUND, "Feedback not found"));
    };
    feedback.add_agent_answer(input.answer);
    state::save_state(&state);
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
struct ReplyInput {
    text: String,
}

/// The person's follow-up in a feedback thread.
async fn reply_feedback(
    AxumState(st): AxumState<SharedState>,
    Path(id): Path<String>,
    Json(input): Json<ReplyInput>,
) -> ApiResult {
    if input.text.trim().is_empty() {
        return Err(json_error(StatusCode::BAD_REQUEST, "Reply is empty"));
    }
    let mut state = st.write().await;
    let Some(feedback) = state
        .feedbacks
        .iter_mut()
        .find(|feedback| feedback.id == id)
    else {
        return Err(json_error(StatusCode::NOT_FOUND, "Feedback not found"));
    };
    feedback.add_user_reply(input.text);
    state::save_state(&state);
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateFeedbackInput {
    resolved: Option<bool>,
    sent_to_agent: Option<bool>,
}

async fn update_feedback(
    AxumState(st): AxumState<SharedState>,
    Path(id): Path<String>,
    Json(input): Json<UpdateFeedbackInput>,
) -> ApiResult {
    let mut state = st.write().await;
    let Some(feedback) = state
        .feedbacks
        .iter_mut()
        .find(|feedback| feedback.id == id)
    else {
        return Err(json_error(StatusCode::NOT_FOUND, "Feedback not found"));
    };
    if let Some(resolved) = input.resolved {
        feedback.resolved = resolved;
    }
    if let Some(sent) = input.sent_to_agent {
        feedback.sent_to_agent = sent;
    }
    state::save_state(&state);
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn delete_feedback(
    AxumState(st): AxumState<SharedState>,
    Path(id): Path<String>,
) -> ApiResult {
    let mut state = st.write().await;
    let before = state.feedbacks.len();
    state.feedbacks.retain(|feedback| feedback.id != id);
    if state.feedbacks.len() == before {
        return Err(json_error(StatusCode::NOT_FOUND, "Feedback not found"));
    }
    state::save_state(&state);
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn create_plan_rest(
    AxumState(st): AxumState<SharedState>,
    headers: HeaderMap,
    Json(input): Json<CreatePlanInput>,
) -> ApiResult {
    let mut state = st.write().await;
    let project_id = input.project_id.filter(|id| !id.is_empty());
    if let Some(id) = &project_id {
        if !state.projects.iter().any(|project| &project.id == id) {
            return Err(json_error(StatusCode::NOT_FOUND, "Project not found"));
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
    state.plans.insert(0, plan.clone());
    state::save_state(&state);
    state::append_history_entry(
        &plan,
        state.positions.get(&id),
        HistoryActor::Ui,
        history_actor_id_from_headers(&headers),
        history_actor_avatar_seed_from_headers(&headers),
        history_source_from_headers(&headers),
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
    Ok(Json(serde_json::json!({ "id": id })))
}

async fn import_plan(
    AxumState(st): AxumState<SharedState>,
    headers: HeaderMap,
    Json(mut plan): Json<Plan>,
) -> ApiResult {
    let mut state = st.write().await;
    state::adopt_foreign_plan(&mut state, &mut plan, None);
    plan.id = state::gen_id("plan");
    plan.created_at = state::now_millis();
    let imported_ids: HashMap<String, String> = plan
        .steps
        .iter()
        .map(|card| (card.id.clone(), state::gen_id("card")))
        .collect();
    for card in &mut plan.steps {
        if let Some(new_id) = imported_ids.get(&card.id) {
            card.id = new_id.clone();
        }
        card.dependencies = card
            .dependencies
            .iter()
            .map(|dependency| {
                imported_ids
                    .get(dependency)
                    .cloned()
                    .unwrap_or_else(|| dependency.clone())
            })
            .collect();
        card.dependency_notes = std::mem::take(&mut card.dependency_notes)
            .into_iter()
            .map(|(id, note)| (imported_ids.get(&id).cloned().unwrap_or(id), note))
            .collect();
    }
    let id = plan.id.clone();
    let title = plan.title.clone();
    state.plans.insert(0, plan.clone());
    state::save_state(&state);
    let changes = state::build_history_changes(None, &plan);
    state::append_history_entry(
        &plan,
        state.positions.get(&id),
        HistoryActor::Ui,
        history_actor_id_from_headers(&headers),
        history_actor_avatar_seed_from_headers(&headers),
        history_source_from_headers(&headers),
        None,
        changes,
        Some("Imported plan".to_string()),
    );
    Ok(Json(serde_json::json!({ "id": id, "title": title })))
}

async fn save_positions(
    AxumState(st): AxumState<SharedState>,
    Path(plan_id): Path<String>,
    Json(positions): Json<HashMap<String, Position>>,
) -> ApiResult {
    let mut state = st.write().await;
    if !state.plans.iter().any(|plan| plan.id == plan_id) {
        return Err(json_error(StatusCode::NOT_FOUND, "Plan not found"));
    }
    state.positions.insert(plan_id, positions);
    state::save_state(&state);
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn add_card_rest(
    AxumState(st): AxumState<SharedState>,
    headers: HeaderMap,
    Path(plan_id): Path<String>,
    Json(input): Json<AddCardInput>,
) -> ApiResult {
    let mut state = st.write().await;
    let projects = state.projects.clone();
    let Some(plan) = state.plans.iter_mut().find(|plan| plan.id == plan_id) else {
        return Err(json_error(StatusCode::NOT_FOUND, "Plan not found"));
    };
    let before_plan = plan.clone();
    let card_project =
        state::card_project_choice(&projects, plan.project_id.as_deref(), input.project_id)
            .map_err(|message| json_error(StatusCode::BAD_REQUEST, message))?;
    let next_order = plan.steps.len() as u32;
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
    if plan.steps.iter().any(|existing| existing.id == card.id) {
        return Err(json_error(StatusCode::CONFLICT, "Card already exists"));
    }
    let id = card.id.clone();
    plan.steps.push(card);
    let after_plan = plan.clone();
    let snapshot_positions = state.positions.get(&plan_id).cloned();
    state::save_state(&state);
    let changes = state::build_history_changes(Some(&before_plan), &after_plan);
    state::append_history_entry(
        &after_plan,
        snapshot_positions.as_ref(),
        HistoryActor::Ui,
        history_actor_id_from_headers(&headers),
        history_actor_avatar_seed_from_headers(&headers),
        history_source_from_headers(&headers),
        history_tx_id_from_headers(&headers),
        changes,
        None,
    );
    Ok(Json(serde_json::json!({ "id": id })))
}

async fn update_card_rest(
    AxumState(st): AxumState<SharedState>,
    headers: HeaderMap,
    Path((plan_id, card_id)): Path<(String, String)>,
    Json(input): Json<UpdateCardInput>,
) -> ApiResult {
    let mut state = st.write().await;
    let projects = state.projects.clone();
    let Some(plan) = state.plans.iter_mut().find(|plan| plan.id == plan_id) else {
        return Err(json_error(StatusCode::NOT_FOUND, "Plan not found"));
    };
    let before_plan = plan.clone();
    let plan_project_id = plan.project_id.clone();
    let Some(card) = plan.steps.iter_mut().find(|card| card.id == card_id) else {
        return Err(json_error(StatusCode::NOT_FOUND, "Card not found"));
    };
    if let Some(value) = input.title {
        card.title = value;
    }
    if let Some(value) = input.description {
        card.description = value;
    }
    if let Some(value) = input.card_type {
        card.card_type = parse_card_type(&value);
    }
    if let Some(value) = input.project_id {
        card.project_id =
            state::card_project_choice(&projects, plan_project_id.as_deref(), Some(value))
                .map_err(|message| json_error(StatusCode::BAD_REQUEST, message))?;
    }
    if let Some(value) = input.files {
        card.files = value;
    }
    if let Some(value) = input.dependencies {
        card.dependencies = value;
    }
    if let Some(value) = input.dependency_notes {
        card.dependency_notes = value;
    }
    card.prune_dependency_notes();
    if let Some(value) = input.file_changes {
        card.file_changes = value;
    }
    let after_plan = plan.clone();
    let snapshot_positions = state.positions.get(&plan_id).cloned();
    state::save_state(&state);
    let changes = state::build_history_changes(Some(&before_plan), &after_plan);
    state::append_history_entry(
        &after_plan,
        snapshot_positions.as_ref(),
        HistoryActor::Ui,
        history_actor_id_from_headers(&headers),
        history_actor_avatar_seed_from_headers(&headers),
        history_source_from_headers(&headers),
        history_tx_id_from_headers(&headers),
        changes,
        None,
    );
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn delete_card_rest(
    AxumState(st): AxumState<SharedState>,
    headers: HeaderMap,
    Path((plan_id, card_id)): Path<(String, String)>,
) -> ApiResult {
    let mut state = st.write().await;
    let Some(plan_index) = state.plans.iter().position(|plan| plan.id == plan_id) else {
        return Err(json_error(StatusCode::NOT_FOUND, "Plan not found"));
    };
    let before_plan = state.plans[plan_index].clone();
    let removed_title = before_plan
        .steps
        .iter()
        .find(|card| card.id == card_id)
        .map(|card| card.title.clone())
        .unwrap_or_else(|| "Untitled".to_string());

    let removed = {
        let plan = &mut state.plans[plan_index];
        let before = plan.steps.len();
        plan.steps.retain(|card| card.id != card_id);
        if plan.steps.len() == before {
            false
        } else {
            for card in &mut plan.steps {
                card.dependencies
                    .retain(|dependency| dependency != &card_id);
            }
            true
        }
    };

    if !removed {
        return Err(json_error(StatusCode::NOT_FOUND, "Card not found"));
    }

    if let Some(plan_positions) = state.positions.get_mut(&plan_id) {
        plan_positions.remove(&card_id);
    }
    state
        .feedbacks
        .retain(|feedback| feedback.card_id != card_id);
    let after_plan = state.plans[plan_index].clone();
    let snapshot_positions = state.positions.get(&plan_id).cloned();
    state::save_state(&state);
    let changes = state::build_history_changes(Some(&before_plan), &after_plan);
    state::append_history_entry(
        &after_plan,
        snapshot_positions.as_ref(),
        HistoryActor::Ui,
        history_actor_id_from_headers(&headers),
        history_actor_avatar_seed_from_headers(&headers),
        history_source_from_headers(&headers),
        history_tx_id_from_headers(&headers),
        changes,
        Some(format!("Removed card: {removed_title}")),
    );
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn delete_plan(
    AxumState(st): AxumState<SharedState>,
    Path(plan_id): Path<String>,
) -> ApiResult {
    let mut state = st.write().await;
    let before = state.plans.len();
    state.plans.retain(|plan| plan.id != plan_id);
    if state.plans.len() == before {
        return Err(json_error(StatusCode::NOT_FOUND, "Plan not found"));
    }
    state.positions.remove(&plan_id);
    state::prune_orphan_feedback(&mut state);
    state::save_state(&state);
    state::delete_history(&plan_id);
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn fork_plan_rest(
    AxumState(st): AxumState<SharedState>,
    headers: HeaderMap,
    Path(plan_id): Path<String>,
    Json(input): Json<ForkPlanInput>,
) -> ApiResult {
    let mut state = st.write().await;
    let Some(source_plan) = state.plans.iter().find(|plan| plan.id == plan_id).cloned() else {
        return Err(json_error(StatusCode::NOT_FOUND, "Plan not found"));
    };

    let source_positions = state.positions.get(&plan_id).cloned();
    let next_plan_id = state::gen_id("plan");
    let next_title = input
        .title
        .map(|value| value.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| format!("{} local copy", source_plan.title));

    let card_id_map: HashMap<String, String> = source_plan
        .steps
        .iter()
        .map(|card| (card.id.clone(), state::gen_id("card")))
        .collect();

    let next_steps = source_plan
        .steps
        .iter()
        .map(|card| Card {
            id: card_id_map
                .get(&card.id)
                .cloned()
                .unwrap_or_else(|| state::gen_id("card")),
            title: card.title.clone(),
            description: card.description.clone(),
            card_type: card.card_type.clone(),
            project_id: card.project_id.clone(),
            legacy_repo: String::new(),
            run: Default::default(),
            run_history: Vec::new(),
            files: card.files.clone(),
            dependencies: card
                .dependencies
                .iter()
                .map(|dependency| {
                    card_id_map
                        .get(dependency)
                        .cloned()
                        .unwrap_or_else(|| dependency.clone())
                })
                .collect(),
            dependency_notes: card
                .dependency_notes
                .iter()
                .map(|(dependency, note)| {
                    (
                        card_id_map
                            .get(dependency)
                            .cloned()
                            .unwrap_or_else(|| dependency.clone()),
                        note.clone(),
                    )
                })
                .collect(),
            file_changes: card.file_changes.clone(),
            order: card.order,
        })
        .collect::<Vec<_>>();

    let next_positions = source_positions
        .as_ref()
        .map(|positions| {
            positions
                .iter()
                .filter_map(|(card_id, position)| {
                    card_id_map
                        .get(card_id)
                        .cloned()
                        .map(|next_card_id| (next_card_id, position.clone()))
                })
                .collect::<HashMap<_, _>>()
        })
        .unwrap_or_default();

    let forked_plan = Plan {
        id: next_plan_id.clone(),
        title: next_title.clone(),
        icon: source_plan.icon.clone(),
        description: source_plan.description.clone(),
        steps: next_steps,
        created_at: state::now_millis(),
        pinned: false,
        project_id: source_plan.project_id.clone(),
        created_by: None,
    };

    state.plans.insert(0, forked_plan.clone());
    state.positions.insert(next_plan_id.clone(), next_positions);
    state::save_state(&state);
    state::append_history_entry(
        &forked_plan,
        state.positions.get(&next_plan_id),
        HistoryActor::Ui,
        history_actor_id_from_headers(&headers),
        history_actor_avatar_seed_from_headers(&headers),
        history_source_from_headers(&headers),
        None,
        vec![HistoryChange {
            kind: HistoryChangeKind::PlanCreated,
            card_id: None,
            title: Some(next_title.clone()),
            changed_fields: Vec::new(),
            dependencies_added: Vec::new(),
            dependencies_removed: Vec::new(),
            files_added: Vec::new(),
            files_removed: Vec::new(),
            file_changes_updated: Vec::new(),
            before: None,
            after: None,
        }],
        Some("Saved local copy".to_string()),
    );

    Ok(Json(
        serde_json::json!({ "id": next_plan_id, "title": next_title }),
    ))
}

async fn toggle_pin(
    AxumState(st): AxumState<SharedState>,
    Path(plan_id): Path<String>,
) -> ApiResult {
    let mut state = st.write().await;
    let Some(plan) = state.plans.iter_mut().find(|plan| plan.id == plan_id) else {
        return Err(json_error(StatusCode::NOT_FOUND, "Plan not found"));
    };
    plan.pinned = !plan.pinned;
    let pinned = plan.pinned;
    state::save_state(&state);
    Ok(Json(serde_json::json!({ "ok": true, "pinned": pinned })))
}

async fn get_history(
    AxumState(st): AxumState<SharedState>,
    Path(plan_id): Path<String>,
    Query(query): Query<HistoryQuery>,
) -> Json<serde_json::Value> {
    let _guard = st.read().await;
    let history = state::load_history(&plan_id);
    let total = history.entries.len();
    let offset = query.offset.unwrap_or(0).min(total);
    let limit = query.limit.unwrap_or(20).clamp(1, 100);
    let end = total.saturating_sub(offset);
    let start = end.saturating_sub(limit);
    let entries = history.entries[start..end].to_vec();
    Json(serde_json::json!({
        "planId": history.plan_id,
        "entries": entries,
        "total": total,
        "offset": offset,
        "limit": limit,
        "hasMore": start > 0,
        "hasPrevious": offset > 0,
    }))
}

async fn clear_history(
    AxumState(st): AxumState<SharedState>,
    Path(plan_id): Path<String>,
) -> Json<serde_json::Value> {
    let _guard = st.write().await;
    state::delete_history(&plan_id);
    Json(serde_json::json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::is_allowed_host;

    #[test]
    fn only_this_server_is_an_allowed_host() {
        for ok in ["127.0.0.1:3100", "localhost:3100", "[::1]:3100"] {
            assert!(is_allowed_host(ok), "{ok}");
        }
        for bad in [
            "evil.com:3100",
            "127.0.0.1",
            "127.0.0.1:80",
            "localhost.evil.com:3100",
            "127.0.0.1.nip.io:3100",
        ] {
            assert!(!is_allowed_host(bad), "{bad}");
        }
    }
}
