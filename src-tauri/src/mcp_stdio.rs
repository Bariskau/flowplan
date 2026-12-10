//! `FlowPlan --mcp-stdio`: a bridge for MCP clients that only speak stdio
//! (Claude Desktop, for one, wants https or stdio). It reads JSON-RPC lines
//! on stdin, forwards each to the running app's streamable HTTP endpoint on
//! 127.0.0.1, and writes the replies to stdout. No UI starts in this mode.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::time::Duration;

use serde_json::{json, Value};

const HOST: &str = "127.0.0.1";

struct Reply {
    status: u16,
    session: Option<String>,
    content_type: String,
    body: Vec<u8>,
}

/// One HTTP/1.1 POST over a fresh connection (the endpoint is local).
fn post(body: &str, session: Option<&str>) -> std::io::Result<Reply> {
    let port = crate::server::SERVER_PORT;
    let mut stream = TcpStream::connect((HOST, port))?;
    stream.set_read_timeout(Some(Duration::from_secs(600)))?;
    let mut request = format!(
        "POST /mcp HTTP/1.1\r\nHost: {HOST}:{port}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n",
        body.len()
    );
    if let Some(id) = session {
        request.push_str(&format!("Mcp-Session-Id: {id}\r\n"));
    }
    request.push_str("\r\n");
    stream.write_all(request.as_bytes())?;
    stream.write_all(body.as_bytes())?;

    let mut reader = BufReader::new(stream);
    let mut status_line = String::new();
    reader.read_line(&mut status_line)?;
    let status = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse().ok())
        .unwrap_or(0);
    let mut session_id = None;
    let mut content_type = String::new();
    let mut chunked = false;
    let mut length: Option<usize> = None;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 {
            break;
        }
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            let value = value.trim();
            match name.trim().to_ascii_lowercase().as_str() {
                "mcp-session-id" => session_id = Some(value.to_string()),
                "content-type" => content_type = value.to_ascii_lowercase(),
                "transfer-encoding" => chunked = value.eq_ignore_ascii_case("chunked"),
                "content-length" => length = value.parse().ok(),
                _ => {}
            }
        }
    }
    let mut body = Vec::new();
    if chunked {
        loop {
            let mut size_line = String::new();
            if reader.read_line(&mut size_line)? == 0 {
                break;
            }
            let size = usize::from_str_radix(size_line.trim().split(';').next().unwrap_or("0"), 16)
                .unwrap_or(0);
            if size == 0 {
                break;
            }
            let mut chunk = vec![0; size];
            reader.read_exact(&mut chunk)?;
            body.extend_from_slice(&chunk);
            let mut crlf = [0; 2];
            reader.read_exact(&mut crlf)?;
        }
    } else if let Some(length) = length {
        body.resize(length, 0);
        reader.read_exact(&mut body)?;
    } else {
        reader.read_to_end(&mut body)?;
    }
    Ok(Reply {
        status,
        session: session_id,
        content_type,
        body,
    })
}

/// The JSON-RPC messages in a reply: one JSON body, or the `data:` events of an SSE stream.
fn messages(reply: &Reply) -> Vec<String> {
    let text = String::from_utf8_lossy(&reply.body);
    if reply.content_type.starts_with("text/event-stream") {
        let mut out = Vec::new();
        let mut data = String::new();
        for line in text.lines() {
            if let Some(rest) = line.strip_prefix("data:") {
                if !data.is_empty() {
                    data.push('\n');
                }
                data.push_str(rest.trim_start());
            } else if line.is_empty() && !data.is_empty() {
                out.push(std::mem::take(&mut data));
            }
        }
        if !data.is_empty() {
            out.push(data);
        }
        out.into_iter()
            .filter(|message| !message.trim().is_empty())
            .collect()
    } else if text.trim().is_empty() {
        Vec::new()
    } else {
        vec![text.trim().to_string()]
    }
}

fn error_for(message: &Value, text: &str) -> Option<String> {
    let id = message.get("id")?.clone();
    Some(
        json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32000, "message": text}}).to_string(),
    )
}

pub fn run() {
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    let mut session: Option<String> = None;
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let message: Value = serde_json::from_str(line).unwrap_or(Value::Null);
        let mut out = Vec::new();
        match post(line, session.as_deref()) {
            Ok(reply) => {
                if let Some(id) = reply.session.clone() {
                    session = Some(id);
                }
                if reply.status == 404 && session.is_some() {
                    // The app restarted and forgot the session: start over.
                    session = None;
                }
                if (200..300).contains(&reply.status) {
                    out = messages(&reply);
                } else if let Some(error) = error_for(
                    &message,
                    &format!(
                        "FlowPlan answered HTTP {}: {}",
                        reply.status,
                        String::from_utf8_lossy(&reply.body).trim()
                    ),
                ) {
                    out.push(error);
                }
            }
            Err(_) => {
                if let Some(error) = error_for(
                    &message,
                    "FlowPlan is not running. Open the FlowPlan app, then try again.",
                ) {
                    out.push(error);
                }
            }
        }
        for reply in out {
            if writeln!(stdout, "{reply}")
                .and_then(|_| stdout.flush())
                .is_err()
            {
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_sse_and_json_replies() {
        let sse = Reply {
            status: 200,
            session: None,
            content_type: "text/event-stream".into(),
            body: b"event: message\ndata: {\"id\":1}\n\ndata: {\"id\":2}\n\n".to_vec(),
        };
        assert_eq!(messages(&sse), vec!["{\"id\":1}", "{\"id\":2}"]);
        let plain = Reply {
            status: 200,
            session: None,
            content_type: "application/json".into(),
            body: b" {\"id\":3}\n".to_vec(),
        };
        assert_eq!(messages(&plain), vec!["{\"id\":3}"]);
    }

    #[test]
    fn notifications_get_no_error_reply() {
        assert!(error_for(&json!({"method": "notifications/initialized"}), "x").is_none());
        assert!(error_for(&json!({"id": 7, "method": "tools/list"}), "x")
            .unwrap()
            .contains("\"id\":7"));
    }
}
