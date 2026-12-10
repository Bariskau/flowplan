//! Per-session bearer tokens for agents started from FlowPlan's terminal.
//!
//! Each terminal session that runs a card gets a random token. The agent
//! sends it to the MCP server as `Authorization: Bearer <token>`, which lets
//! `start_card` / `complete_card` find the card without the agent passing
//! ids, and stops a session from changing another card's status. A token is
//! revoked as soon as its terminal exits.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

#[derive(Debug, Clone)]
pub struct RunContext {
    pub session_id: String,
    pub plan_id: String,
    pub card_id: String,
}

static TOKENS: LazyLock<Mutex<HashMap<String, RunContext>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Tokens of chats started in a project with no plan yet, by session id: a
/// plan such a chat creates is linked to it, and to no other chat.
static CHAT_TOKENS: LazyLock<Mutex<HashMap<String, String>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub fn register_chat(token: &str, session_id: &str) {
    CHAT_TOKENS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .insert(token.to_string(), session_id.to_string());
}

/// 32 random bytes, hex encoded.
pub fn new_token() -> String {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).expect("the OS random number generator is unavailable");
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub fn register(token: &str, context: RunContext) {
    TOKENS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .insert(token.to_string(), context);
}

pub fn revoke(token: &str) {
    TOKENS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .remove(token);
    CHAT_TOKENS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .remove(token);
}

pub fn lookup(token: &str) -> Option<RunContext> {
    TOKENS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get(token)
        .cloned()
}

/// How an MCP request identified itself.
pub enum Caller {
    /// No bearer token: an agent the user connected on their own.
    Anonymous,
    /// A live FlowPlan terminal session.
    Session(RunContext),
    /// A live FlowPlan project chat (no plan yet), by session id.
    Chat(String),
    /// A token that is unknown or whose terminal has exited.
    Expired,
}

pub fn caller_from_headers(headers: &http::HeaderMap) -> Caller {
    let Some(value) = headers
        .get(http::header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
    else {
        return Caller::Anonymous;
    };
    let Some(token) = value.strip_prefix("Bearer ").map(str::trim) else {
        return Caller::Anonymous;
    };
    if let Some(context) = lookup(token) {
        return Caller::Session(context);
    }
    let chat = CHAT_TOKENS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get(token)
        .cloned();
    match chat {
        Some(session_id) => Caller::Chat(session_id),
        None => Caller::Expired,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_resolve_until_revoked() {
        let token = new_token();
        assert_eq!(token.len(), 64);
        assert_ne!(token, new_token());
        register(
            &token,
            RunContext {
                session_id: "s".into(),
                plan_id: "p".into(),
                card_id: "c".into(),
            },
        );
        let mut headers = http::HeaderMap::new();
        headers.insert(
            http::header::AUTHORIZATION,
            format!("Bearer {token}").parse().unwrap(),
        );
        assert!(
            matches!(caller_from_headers(&headers), Caller::Session(ctx) if ctx.card_id == "c")
        );
        revoke(&token);
        assert!(matches!(caller_from_headers(&headers), Caller::Expired));
        assert!(matches!(
            caller_from_headers(&http::HeaderMap::new()),
            Caller::Anonymous
        ));
    }
}
