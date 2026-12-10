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
    service::{
        self, AddCardInput, HistoryMeta, HistoryQuery, NewFeedback, NewPlan, ServiceError,
        UpdateCardInput,
    },
    state::{FeedbackType, HistoryActor, Plan, Position, SharedState},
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

fn service_error(error: ServiceError) -> ApiError {
    let status = match &error {
        ServiceError::NotFound(_) => StatusCode::NOT_FOUND,
        ServiceError::BadRequest(_) => StatusCode::BAD_REQUEST,
        ServiceError::Conflict(_) => StatusCode::CONFLICT,
    };
    json_error(status, error)
}

fn ok() -> ApiResult {
    Ok(Json(serde_json::json!({ "ok": true })))
}

fn header_str<'a>(headers: &'a HeaderMap, name: &'static str) -> Option<&'a str> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

/// History metadata from the `X-Flowplan-*` headers. `X-Flowplan-Tx` groups
/// the writes of one step (an undo, say) into one history entry.
fn history_from_headers(headers: &HeaderMap) -> HistoryMeta {
    HistoryMeta {
        actor: HistoryActor::Ui,
        actor_id: service::history_actor_id(header_str(headers, "X-Flowplan-Actor")),
        actor_avatar_seed: header_str(headers, "X-Flowplan-Avatar")
            .map(|value| value.chars().take(96).collect::<String>())
            .filter(|value| !value.is_empty()),
        source: service::history_source(header_str(headers, "X-Flowplan-Source")),
        tx_id: service::history_tx_id(header_str(headers, "X-Flowplan-Tx")),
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
    let id = service::add_feedback(
        &mut state,
        NewFeedback {
            card_id: input.card_id,
            feedback_type: input.feedback_type,
            text: input.text,
            owner_user_id: input.owner_user_id,
            owner_username: input.owner_username,
            owner_avatar_seed: input.owner_avatar_seed,
        },
    );
    Ok(Json(serde_json::json!({ "id": id })))
}

async fn answer_feedback(
    AxumState(st): AxumState<SharedState>,
    Path(id): Path<String>,
    Json(input): Json<AnswerInput>,
) -> ApiResult {
    let mut state = st.write().await;
    service::answer_feedback(&mut state, &id, input.answer).map_err(service_error)?;
    ok()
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
    let mut state = st.write().await;
    service::reply_feedback(&mut state, &id, input.text).map_err(service_error)?;
    ok()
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
    service::update_feedback(&mut state, &id, input.resolved, input.sent_to_agent)
        .map_err(service_error)?;
    ok()
}

async fn delete_feedback(
    AxumState(st): AxumState<SharedState>,
    Path(id): Path<String>,
) -> ApiResult {
    let mut state = st.write().await;
    service::delete_feedback(&mut state, &id).map_err(service_error)?;
    ok()
}

async fn create_plan_rest(
    AxumState(st): AxumState<SharedState>,
    headers: HeaderMap,
    Json(input): Json<CreatePlanInput>,
) -> ApiResult {
    let mut state = st.write().await;
    let id = service::create_plan(
        &mut state,
        NewPlan {
            title: input.title,
            icon: input.icon,
            description: input.description,
            project_id: input.project_id,
        },
        history_from_headers(&headers),
    )
    .map_err(service_error)?;
    Ok(Json(serde_json::json!({ "id": id })))
}

async fn import_plan(
    AxumState(st): AxumState<SharedState>,
    headers: HeaderMap,
    Json(plan): Json<Plan>,
) -> ApiResult {
    let mut state = st.write().await;
    let (id, title) = service::import_plan(&mut state, plan, None, history_from_headers(&headers));
    Ok(Json(serde_json::json!({ "id": id, "title": title })))
}

async fn save_positions(
    AxumState(st): AxumState<SharedState>,
    Path(plan_id): Path<String>,
    Json(positions): Json<HashMap<String, Position>>,
) -> ApiResult {
    let mut state = st.write().await;
    service::save_positions(&mut state, &plan_id, positions).map_err(service_error)?;
    ok()
}

async fn add_card_rest(
    AxumState(st): AxumState<SharedState>,
    headers: HeaderMap,
    Path(plan_id): Path<String>,
    Json(input): Json<AddCardInput>,
) -> ApiResult {
    let mut state = st.write().await;
    let id = service::add_card(&mut state, &plan_id, input, history_from_headers(&headers))
        .map_err(service_error)?;
    Ok(Json(serde_json::json!({ "id": id })))
}

async fn update_card_rest(
    AxumState(st): AxumState<SharedState>,
    headers: HeaderMap,
    Path((plan_id, card_id)): Path<(String, String)>,
    Json(input): Json<UpdateCardInput>,
) -> ApiResult {
    let mut state = st.write().await;
    let meta = history_from_headers(&headers);
    service::update_card(&mut state, &plan_id, &card_id, input, meta).map_err(service_error)?;
    ok()
}

async fn delete_card_rest(
    AxumState(st): AxumState<SharedState>,
    headers: HeaderMap,
    Path((plan_id, card_id)): Path<(String, String)>,
) -> ApiResult {
    let mut state = st.write().await;
    let meta = history_from_headers(&headers);
    service::delete_card(&mut state, &plan_id, &card_id, meta).map_err(service_error)?;
    ok()
}

async fn delete_plan(
    AxumState(st): AxumState<SharedState>,
    Path(plan_id): Path<String>,
) -> ApiResult {
    let mut state = st.write().await;
    service::delete_plan(&mut state, &plan_id).map_err(service_error)?;
    ok()
}

async fn fork_plan_rest(
    AxumState(st): AxumState<SharedState>,
    headers: HeaderMap,
    Path(plan_id): Path<String>,
    Json(input): Json<ForkPlanInput>,
) -> ApiResult {
    let mut state = st.write().await;
    let (id, title) = service::fork_plan(
        &mut state,
        &plan_id,
        input.title,
        history_from_headers(&headers),
    )
    .map_err(service_error)?;
    Ok(Json(serde_json::json!({ "id": id, "title": title })))
}

async fn toggle_pin(
    AxumState(st): AxumState<SharedState>,
    Path(plan_id): Path<String>,
) -> ApiResult {
    let mut state = st.write().await;
    let pinned = service::toggle_pin(&mut state, &plan_id).map_err(service_error)?;
    Ok(Json(serde_json::json!({ "ok": true, "pinned": pinned })))
}

async fn get_history(
    AxumState(st): AxumState<SharedState>,
    Path(plan_id): Path<String>,
    Query(query): Query<HistoryQuery>,
) -> Json<serde_json::Value> {
    let _guard = st.read().await;
    Json(service::history_page(&plan_id, &query))
}

async fn clear_history(
    AxumState(st): AxumState<SharedState>,
    Path(plan_id): Path<String>,
) -> Json<serde_json::Value> {
    let _guard = st.write().await;
    service::clear_history(&plan_id);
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
