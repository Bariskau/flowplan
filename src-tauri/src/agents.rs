//! The coding-agent CLIs FlowPlan can start in its terminal: finding them,
//! and building the command line that connects them to FlowPlan for one
//! session without touching their global configuration.
//!
//! The command is always built here from a fixed table. The webview only
//! names a tool; it can never pass a program or arguments.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::state::{AppState, Card, CliTool, Plan, RunStatus};

pub const MCP_URL: &str = "http://127.0.0.1:3100/mcp";
pub const EXECUTE_GUIDE: &str = include_str!("../resources/prompts/execute.md");
pub const CHAT_GUIDE: &str = include_str!("../resources/prompts/chat.md");
/// How to plan from an idea: learn the code, interview the user, confirm, build.
pub const PLAN_GUIDE: &str = include_str!("../resources/prompts/plan.md");
const TOKEN_ENV: &str = "FLOWPLAN_SESSION_TOKEN";

/// What a terminal session runs.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SessionTool {
    Claude,
    Codex,
    Agy,
    Shell,
}

impl SessionTool {
    pub fn cli(self) -> Option<CliTool> {
        match self {
            SessionTool::Claude => Some(CliTool::Claude),
            SessionTool::Codex => Some(CliTool::Codex),
            SessionTool::Agy => Some(CliTool::Agy),
            SessionTool::Shell => None,
        }
    }

    /// The key used in settings files.
    pub fn key(self) -> &'static str {
        match self {
            SessionTool::Claude => "claude",
            SessionTool::Codex => "codex",
            SessionTool::Agy => "agy",
            SessionTool::Shell => "shell",
        }
    }

    pub fn binary(self) -> &'static str {
        match self {
            SessionTool::Claude => "claude",
            SessionTool::Codex => "codex",
            SessionTool::Agy => "agy",
            SessionTool::Shell => "sh",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            SessionTool::Claude => "Claude Code",
            SessionTool::Codex => "Codex",
            SessionTool::Agy => "Antigravity",
            SessionTool::Shell => "Shell",
        }
    }
}

/* ---------- environment ---------- */

/// macOS apps started from Finder get a minimal PATH, so tools installed by
/// the user's shell profile (npm, Homebrew, ~/.local/bin) are invisible.
/// Ask the login shell once for its PATH.
pub fn login_path() -> &'static str {
    static PATH: OnceLock<String> = OnceLock::new();
    PATH.get_or_init(|| {
        let inherited = std::env::var("PATH").unwrap_or_default();
        #[cfg(unix)]
        {
            let shell = user_shell();
            if let Some(output) = run_with_timeout(
                Command::new(&shell).args(["-l", "-c", "printf '%s' \"$PATH\""]),
                Duration::from_secs(4),
            ) {
                let from_shell = String::from_utf8_lossy(&output).trim().to_string();
                if !from_shell.is_empty() {
                    return merge_paths(&from_shell, &inherited);
                }
            }
        }
        let home = dirs::home_dir().unwrap_or_default();
        let extra = [
            home.join(".local/bin"),
            home.join(".npm-global/bin"),
            home.join(".bun/bin"),
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
        ]
        .iter()
        .map(|path| path.to_string_lossy().to_string())
        .collect::<Vec<_>>()
        .join(":");
        merge_paths(&inherited, &extra)
    })
}

fn merge_paths(first: &str, second: &str) -> String {
    let mut seen = Vec::<&str>::new();
    for dir in first.split(':').chain(second.split(':')) {
        if !dir.is_empty() && !seen.contains(&dir) {
            seen.push(dir);
        }
    }
    seen.join(":")
}

pub fn user_shell() -> String {
    std::env::var("SHELL")
        .ok()
        .filter(|shell| Path::new(shell).is_file())
        .or_else(|| {
            // macOS ships zsh; many Linux systems have only bash or sh.
            ["/bin/zsh", "/bin/bash", "/usr/bin/bash", "/bin/sh"]
                .into_iter()
                .find(|shell| Path::new(shell).is_file())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "/bin/sh".to_string())
}

pub fn find_binary(name: &str) -> Option<PathBuf> {
    login_path()
        .split(':')
        .map(|dir| Path::new(dir).join(name))
        .find(|candidate| candidate.is_file())
}

/// Runs a short command and returns stdout, or None on failure or timeout.
pub fn run_with_timeout(command: &mut Command, timeout: Duration) -> Option<Vec<u8>> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let started = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let mut out = Vec::new();
                if let Some(mut stdout) = child.stdout.take() {
                    use std::io::Read;
                    let _ = stdout.read_to_end(&mut out);
                }
                return status.success().then_some(out);
            }
            Ok(None) if started.elapsed() < timeout => {
                std::thread::sleep(Duration::from_millis(25))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

/* ---------- detection ---------- */

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliInfo {
    pub tool: CliTool,
    pub label: &'static str,
    pub installed: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    /// Whether FlowPlan can reach the agent's status tools. Claude and Codex
    /// get MCP per session; Antigravity needs a one-time `agy mcp add`.
    pub mcp_ready: bool,
    pub install_command: &'static str,
    pub docs_url: &'static str,
    /// Command that registers FlowPlan globally for agents the user starts
    /// outside FlowPlan (the "Connect agents" screen).
    pub connect_command: &'static str,
}

pub fn detect(tool: CliTool) -> CliInfo {
    let session_tool = match tool {
        CliTool::Claude => SessionTool::Claude,
        CliTool::Codex => SessionTool::Codex,
        CliTool::Agy => SessionTool::Agy,
    };
    let path = find_binary(session_tool.binary());
    let version = path.as_ref().and_then(|path| {
        run_with_timeout(Command::new(path).arg("--version"), Duration::from_secs(5)).map(|out| {
            String::from_utf8_lossy(&out)
                .lines()
                .next()
                .unwrap_or_default()
                .trim()
                .to_string()
        })
    });
    let mcp_ready = match tool {
        CliTool::Agy => path.as_ref().is_some_and(|path| {
            run_with_timeout(
                Command::new(path).args(["mcp", "list"]),
                Duration::from_secs(5),
            )
            .is_some_and(|out| String::from_utf8_lossy(&out).contains("flowplan"))
        }),
        CliTool::Claude | CliTool::Codex => path.is_some(),
    };
    let (install_command, docs_url, connect_command) = match tool {
        CliTool::Claude => (
            "npm install -g @anthropic-ai/claude-code",
            "https://docs.claude.com/en/docs/claude-code/setup",
            "claude mcp add --transport http flowplan http://127.0.0.1:3100/mcp",
        ),
        CliTool::Codex => (
            "npm install -g @openai/codex",
            "https://developers.openai.com/codex/cli",
            "codex mcp add flowplan --url http://127.0.0.1:3100/mcp",
        ),
        CliTool::Agy => (
            "Install Antigravity, then run \"agy install\"",
            "https://antigravity.google/docs",
            "agy mcp add flowplan http://127.0.0.1:3100/mcp",
        ),
    };
    CliInfo {
        tool,
        label: session_tool.label(),
        installed: path.is_some(),
        path: path.map(|path| path.to_string_lossy().to_string()),
        version,
        mcp_ready,
        install_command,
        docs_url,
        connect_command,
    }
}

/// True when the user's Codex config sets its own developer_instructions;
/// FlowPlan then leaves them alone and puts its guide in the first message.
fn codex_has_own_instructions() -> bool {
    let Some(home) = dirs::home_dir() else {
        return false;
    };
    let config = std::env::var("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home.join(".codex"))
        .join("config.toml");
    std::fs::read_to_string(config).is_ok_and(|text| {
        text.lines()
            .any(|line| line.trim_start().starts_with("developer_instructions"))
    })
}

/* ---------- the session's first message ---------- */

fn status_word(status: RunStatus) -> &'static str {
    match status {
        RunStatus::Pending => "not started",
        RunStatus::Running => "running",
        RunStatus::Done => "done",
        RunStatus::Failed => "failed",
        RunStatus::Skipped => "skipped",
        RunStatus::NeedsReview => "needs review",
        RunStatus::Stopped => "stopped",
    }
}

/// The card brief the agent starts from.
pub fn first_message(state: &AppState, plan: &Plan, card: &Card, cwd: &str) -> String {
    let mut out = String::new();
    out.push_str(&format!(
        "Run this FlowPlan card. Start by calling the flowplan `start_card` tool.\n\n\
         Plan: {} (plan_id: {})\nCard: {} (card_id: {}, type: {})\nProject folder: {}\n",
        plan.title,
        plan.id,
        card.title,
        card.id,
        card.card_type.as_str(),
        cwd
    ));
    if !card.description.trim().is_empty() {
        out.push_str(&format!("\n## What to do\n{}\n", card.description.trim()));
    }
    if !card.files.is_empty() || !card.file_changes.is_empty() {
        out.push_str("\n## Files\n");
        let mut paths: Vec<&String> = card.files.iter().collect();
        for path in card.file_changes.keys() {
            if !paths.contains(&path) {
                paths.push(path);
            }
        }
        for path in paths {
            match card.file_changes.get(path) {
                Some(change) => out.push_str(&format!(
                    "- {path} ({}; the card has a proposed version, read it with get_card)\n",
                    change.change_type
                )),
                None => out.push_str(&format!("- {path}\n")),
            }
        }
    }
    let dependencies: Vec<&Card> = card
        .dependencies
        .iter()
        .filter_map(|id| plan.steps.iter().find(|candidate| &candidate.id == id))
        .collect();
    if !dependencies.is_empty() {
        out.push_str("\n## Cards this one builds on\n");
        for dependency in dependencies {
            out.push_str(&format!(
                "- {} [{}]",
                dependency.title,
                status_word(dependency.run.status)
            ));
            if let Some(summary) = dependency
                .run
                .summary
                .as_deref()
                .filter(|s| !s.trim().is_empty())
            {
                out.push_str(&format!(": {}", summary.trim()));
            }
            out.push('\n');
        }
    }
    // Other cards running in the same folder right now: their agents edit the
    // same working tree, so this one has to stay clear of their files.
    let project = card.project_id.as_deref().or(plan.project_id.as_deref());
    let alongside: Vec<(&Plan, &Card)> = state
        .plans
        .iter()
        .flat_map(|other_plan| {
            other_plan
                .steps
                .iter()
                .map(move |other| (other_plan, other))
        })
        .filter(|(other_plan, other)| {
            other.id != card.id
                && other.run.status == RunStatus::Running
                && project.is_some()
                && other
                    .project_id
                    .as_deref()
                    .or(other_plan.project_id.as_deref())
                    == project
        })
        .collect();
    if !alongside.is_empty() {
        out.push_str(
            "\n## Running at the same time in this folder\n\
             Other agents are working in this same working tree now. Leave the files they change alone; \
             if this card truly needs one of them, make the smallest change and name it in your complete_card summary. \
             Never revert or reformat changes you did not make, and expect the build or tests to see their half-done work.\n",
        );
        for (other_plan, other) in alongside {
            let mut files: Vec<&str> = other.file_changes.keys().map(String::as_str).collect();
            files.sort_unstable();
            out.push_str(&format!("- {}", other.title));
            if other_plan.id != plan.id {
                out.push_str(&format!(" (plan: {})", other_plan.title));
            }
            if !files.is_empty() {
                out.push_str(&format!(": changes {}", files.join(", ")));
            }
            out.push('\n');
        }
    }
    let open_feedback = state
        .feedbacks
        .iter()
        .filter(|feedback| feedback.card_id == card.id && !feedback.read)
        .count();
    if open_feedback > 0 {
        out.push_str(&format!(
            "\nThis card has {open_feedback} feedback item(s) from the person. Read them with get_all_feedback before you start.\n"
        ));
    }
    out
}

/* ---------- launching ---------- */

pub struct Launch {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    /// Session folder to delete when the terminal exits.
    pub temp_dir: Option<PathBuf>,
}

/// How an agent session is connected to FlowPlan: a card run (a session
/// token, the execute guide and the card brief as its first message) or a
/// plan chat (the chat guide and no first message: the user starts it).
pub struct CardRunRequest<'a> {
    pub token: Option<&'a str>,
    pub message: Option<&'a str>,
    pub guide: &'a str,
    pub session_dir: PathBuf,
}

/// The chat guide with the plan it is about.
pub fn chat_guide(plan: &Plan, cwd: &str) -> String {
    let mut guide = format!(
        "{CHAT_GUIDE}\n## This conversation\n\nPlan: {} (plan_id: {})\nProject folder: {}\n",
        plan.title, plan.id, cwd
    );
    if plan.steps.is_empty() {
        // An empty plan is planned the same way as a new one, into this plan.
        guide.push_str(&format!(
            "\nThis plan has no cards yet. Plan the user's request into it (skip create_plan; add the cards to plan_id {}).\n\n{PLAN_GUIDE}",
            plan.id
        ));
    }
    guide
}

/// FlowPlan's skills, for agents that load them from the workspace.
const SKILLS: &[(&str, &str)] = &[
    (
        "flowplan-run-card",
        include_str!("../resources/skills/run-card.md"),
    ),
    (
        "flowplan-plan-task",
        include_str!("../resources/skills/plan-task.md"),
    ),
    (
        "flowplan-feedback",
        include_str!("../resources/skills/feedback.md"),
    ),
];

/// Writes the skills into a session folder as `.agents/skills/<name>/SKILL.md`.
fn write_skills(dir: &std::path::Path) -> Result<(), String> {
    for (name, text) in SKILLS {
        let folder = dir.join(".agents").join("skills").join(name);
        std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
        std::fs::write(folder.join("SKILL.md"), text).map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// The guide for a chat opened in a project before any plan exists.
pub fn project_chat_guide(cwd: &str) -> String {
    format!(
        "{CHAT_GUIDE}\n## This conversation\n\n\
         There is no plan yet. Project folder: {cwd}\n\n\
         The user opened this chat to plan a change in this project. Do not change code here: plan it. Call create_plan \
         with project_path \"{cwd}\". FlowPlan opens the new plan on the user's screen and links this conversation to \
         it, so card references from then on are about that plan. If the user only wants a question answered, answer it \
         without making a plan.\n\n{PLAN_GUIDE}"
    )
}

pub fn build_launch(tool: SessionTool, run: Option<CardRunRequest>) -> Result<Launch, String> {
    let mut launch = build_launch_inner(tool, run)?;
    let extra = crate::providers::launch_args(tool, &crate::providers::for_tool(tool));
    if !extra.is_empty() {
        launch.args.splice(0..0, extra);
    }
    Ok(launch)
}

fn build_launch_inner(tool: SessionTool, run: Option<CardRunRequest>) -> Result<Launch, String> {
    if tool == SessionTool::Shell {
        return Ok(Launch {
            program: PathBuf::from(user_shell()),
            args: vec!["-l".to_string()],
            env: Vec::new(),
            temp_dir: None,
        });
    }
    let program = find_binary(tool.binary()).ok_or_else(|| {
        format!(
            "{} is not installed, or not on your shell's PATH.",
            tool.label()
        )
    })?;
    let Some(run) = run else {
        return Ok(Launch {
            program,
            args: Vec::new(),
            env: Vec::new(),
            temp_dir: None,
        });
    };

    match tool {
        SessionTool::Claude => {
            let mut server = serde_json::json!({ "type": "http", "url": MCP_URL });
            if let Some(token) = run.token {
                server["headers"] =
                    serde_json::json!({ "Authorization": format!("Bearer {token}") });
            }
            let mcp = serde_json::json!({ "mcpServers": { "flowplan": server } });
            let mut args = vec![
                "--mcp-config".into(),
                mcp.to_string(),
                "--append-system-prompt".into(),
                run.guide.into(),
            ];
            if let Some(message) = run.message {
                args.push(message.into());
            }
            Ok(Launch {
                program,
                args,
                env: Vec::new(),
                temp_dir: None,
            })
        }
        SessionTool::Codex => {
            // -c values parse as TOML; a JSON string literal is a valid TOML
            // basic string.
            let toml_str = |value: &str| serde_json::to_string(value).unwrap_or_default();
            let mut args = vec![
                "-c".into(),
                format!("mcp_servers.flowplan.url={}", toml_str(MCP_URL)),
            ];
            let mut env = Vec::new();
            if let Some(token) = run.token {
                args.push("-c".into());
                args.push(format!(
                    "mcp_servers.flowplan.bearer_token_env_var={}",
                    toml_str(TOKEN_ENV)
                ));
                env.push((TOKEN_ENV.into(), token.into()));
            }
            if codex_has_own_instructions() {
                // The user's own instructions win; the guide rides on the
                // first message, or on the MCP server's instructions in a chat.
                if let Some(message) = run.message {
                    args.push(format!("{}\n\n---\n\n{message}", run.guide));
                }
            } else {
                args.push("-c".into());
                args.push(format!("developer_instructions={}", toml_str(run.guide)));
                if let Some(message) = run.message {
                    args.push(message.into());
                }
            }
            Ok(Launch {
                program,
                args,
                env,
                temp_dir: None,
            })
        }
        SessionTool::Agy => {
            // Antigravity takes no MCP servers on the command line. Its
            // guide comes from an AGENTS.md in a session folder added to the
            // workspace; status tools use its own `flowplan` MCP entry.
            std::fs::create_dir_all(&run.session_dir).map_err(|error| error.to_string())?;
            std::fs::write(run.session_dir.join("AGENTS.md"), run.guide)
                .map_err(|error| error.to_string())?;
            write_skills(&run.session_dir)?;
            let mut args = vec![
                "--add-dir".into(),
                run.session_dir.to_string_lossy().to_string(),
            ];
            if let Some(message) = run.message {
                args.push("-i".into());
                args.push(format!(
                    "{message}\nThis session has no FlowPlan session token: pass plan_id and card_id to start_card and complete_card."
                ));
            }
            Ok(Launch {
                program,
                args,
                env: Vec::new(),
                temp_dir: Some(run.session_dir),
            })
        }
        SessionTool::Shell => unreachable!(),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn skills_have_front_matter() {
        for (name, text) in super::SKILLS {
            assert!(text.starts_with("---\n"), "{name}");
            assert!(text.contains(&format!("name: {name}\n")), "{name}");
            assert!(text.contains("description: "), "{name}");
        }
    }

    use super::*;

    #[test]
    fn merged_paths_keep_order_and_drop_duplicates() {
        assert_eq!(merge_paths("/a:/b", "/b:/c:"), "/a:/b:/c");
    }

    #[test]
    fn shell_launch_needs_no_binary_lookup() {
        let launch = build_launch(SessionTool::Shell, None).unwrap();
        assert_eq!(launch.args, vec!["-l".to_string()]);
    }
}
