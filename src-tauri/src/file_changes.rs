//! Reading a card's files from its project folder, to compare a proposed
//! change with what is on disk. FlowPlan only ever reads here, and only
//! inside the project folder.

use std::path::{Component, Path, PathBuf};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::State as TauriState;

#[cfg(test)]
use crate::state::FileChange;
use crate::state::{self, AppState, Hunk, SharedState};

const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;

pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// Resolves a card file path inside `root`. Relative paths are joined to the
/// root; absolute paths must already be inside it. Anything that leaves the
/// root, directly or through a symlink, is refused.
pub fn resolve_in_root(root: &Path, raw: &str) -> Result<PathBuf, String> {
    let root = root
        .canonicalize()
        .map_err(|_| format!("Project folder not found: {}", root.display()))?;
    let raw_path = Path::new(raw.trim());
    let joined = if raw_path.is_absolute() {
        raw_path.to_path_buf()
    } else {
        if raw_path
            .components()
            .any(|component| matches!(component, Component::ParentDir))
        {
            return Err("Paths with '..' are not read.".to_string());
        }
        root.join(raw_path)
    };
    // The file may not exist yet (a planned create); check its nearest
    // existing ancestor instead.
    let mut existing = joined.as_path();
    while !existing.exists() {
        existing = existing
            .parent()
            .ok_or_else(|| "Path is outside the project folder.".to_string())?;
    }
    let canonical_existing = existing.canonicalize().map_err(|error| error.to_string())?;
    if !canonical_existing.starts_with(&root) {
        return Err("Path is outside the project folder.".to_string());
    }
    let rest = joined
        .strip_prefix(existing)
        .map_err(|error| error.to_string())?;
    if rest.as_os_str().is_empty() {
        Ok(canonical_existing)
    } else {
        Ok(canonical_existing.join(rest))
    }
}

/// The current file for a card's change, if the card's project has it.
pub fn read_project_file(
    state: &AppState,
    plan_id: &str,
    card_id: &str,
    path: &str,
) -> Option<Vec<u8>> {
    let plan = state.plans.iter().find(|plan| plan.id == plan_id)?;
    let card = plan.steps.iter().find(|card| card.id == card_id)?;
    let project = card.project_id.as_deref().or(plan.project_id.as_deref());
    let root = state::project_path(state, project)?;
    let file = resolve_in_root(Path::new(&root), path).ok()?;
    let meta = std::fs::metadata(&file).ok()?;
    if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
        return None;
    }
    std::fs::read(file).ok()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocatedHunk {
    /// 1-based line where the hunk was found; None when it couldn't be.
    pub line: Option<u32>,
    pub found: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedChange {
    /// Why nothing could be read, when `current` is None.
    pub unavailable: Option<String>,
    pub exists: bool,
    pub current: Option<String>,
    /// The file changed since the plan was written.
    pub drifted: bool,
    pub hunks: Vec<LocatedHunk>,
    /// The current file with every hunk applied; None unless all hunks with
    /// `before` text were found exactly once.
    pub patched: Option<String>,
}

fn find_unique(haystack: &str, needle: &str) -> Option<usize> {
    let first = haystack.find(needle)?;
    haystack[first + needle.len()..]
        .find(needle)
        .is_none()
        .then_some(first)
}

fn line_of(text: &str, offset: usize) -> u32 {
    text[..offset].matches('\n').count() as u32 + 1
}

/// Locates each hunk in `current` and, when every edit is exact, builds the
/// patched file.
pub fn locate_hunks(current: &str, hunks: &[Hunk]) -> (Vec<LocatedHunk>, Option<String>) {
    let mut located = Vec::new();
    let mut edits: Vec<(usize, usize, &str)> = Vec::new();
    let mut exact = true;
    for hunk in hunks {
        let found = match hunk.before.as_deref().filter(|before| !before.is_empty()) {
            Some(before) => match find_unique(current, before) {
                Some(offset) => {
                    edits.push((offset, offset + before.len(), &hunk.after));
                    Some(line_of(current, offset))
                }
                None => {
                    exact = false;
                    None
                }
            },
            None => {
                exact = false;
                hunk.anchor
                    .as_deref()
                    .filter(|anchor| !anchor.trim().is_empty())
                    .and_then(|anchor| current.find(anchor.trim()))
                    .map(|offset| line_of(current, offset))
                    .or(hunk.start_line)
            }
        };
        located.push(LocatedHunk {
            line: found,
            found: found.is_some(),
        });
    }
    if !exact || edits.is_empty() {
        return (located, None);
    }
    edits.sort_by_key(|edit| edit.0);
    if edits.windows(2).any(|pair| pair[0].1 > pair[1].0) {
        return (located, None);
    }
    let mut patched = String::with_capacity(current.len());
    let mut cursor = 0;
    for (start, end, after) in edits {
        patched.push_str(&current[cursor..start]);
        patched.push_str(after);
        cursor = end;
    }
    patched.push_str(&current[cursor..]);
    (located, Some(patched))
}

#[tauri::command]
pub async fn resolve_file_change(
    st: TauriState<'_, SharedState>,
    plan_id: String,
    card_id: String,
    path: String,
) -> Result<ResolvedChange, String> {
    let s = st.read().await;
    let plan = s
        .plans
        .iter()
        .find(|plan| plan.id == plan_id)
        .ok_or("Plan not found")?;
    let card = plan
        .steps
        .iter()
        .find(|card| card.id == card_id)
        .ok_or("Card not found")?;
    let change = card.file_changes.get(&path).cloned().unwrap_or_default();
    let project = card.project_id.as_deref().or(plan.project_id.as_deref());
    let Some(root) = state::project_path(&s, project) else {
        return Ok(ResolvedChange {
            unavailable: Some("This plan has no project folder.".to_string()),
            exists: false,
            current: None,
            drifted: false,
            hunks: Vec::new(),
            patched: None,
        });
    };
    drop(s);

    tokio::task::spawn_blocking(move || {
        let unavailable = |reason: String| ResolvedChange {
            unavailable: Some(reason),
            exists: false,
            current: None,
            drifted: false,
            hunks: Vec::new(),
            patched: None,
        };
        let file = match resolve_in_root(Path::new(&root), &path) {
            Ok(file) => file,
            Err(reason) => return unavailable(reason),
        };
        let Ok(meta) = std::fs::metadata(&file) else {
            return ResolvedChange {
                unavailable: None,
                exists: false,
                current: None,
                drifted: false,
                hunks: Vec::new(),
                patched: None,
            };
        };
        if !meta.is_file() {
            return unavailable("Not a file.".to_string());
        }
        if meta.len() > MAX_FILE_BYTES {
            return unavailable("The file is larger than 2 MB.".to_string());
        }
        let bytes = match std::fs::read(&file) {
            Ok(bytes) => bytes,
            Err(error) => return unavailable(error.to_string()),
        };
        let drifted = change
            .base_hash
            .as_deref()
            .is_some_and(|hash| hash != sha256_hex(&bytes));
        let Ok(current) = String::from_utf8(bytes) else {
            return unavailable("Binary file.".to_string());
        };
        let (hunks, patched) = locate_hunks(&current, &change.hunks);
        ResolvedChange {
            unavailable: None,
            exists: true,
            current: Some(current),
            drifted,
            hunks,
            patched,
        }
    })
    .await
    .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hunk(before: Option<&str>, after: &str) -> Hunk {
        Hunk {
            before: before.map(str::to_string),
            after: after.to_string(),
            ..Hunk::default()
        }
    }

    #[test]
    fn exact_hunks_patch_the_file() {
        let current = "a\nb\nc\nd\n";
        let (located, patched) = locate_hunks(
            current,
            &[hunk(Some("d\n"), "D\n"), hunk(Some("b\n"), "B\n")],
        );
        assert_eq!(located[0].line, Some(4));
        assert_eq!(located[1].line, Some(2));
        assert_eq!(patched.as_deref(), Some("a\nB\nc\nD\n"));
    }

    #[test]
    fn ambiguous_or_missing_hunks_do_not_patch() {
        let (located, patched) = locate_hunks("x\nx\n", &[hunk(Some("x\n"), "y\n")]);
        assert!(!located[0].found);
        assert!(patched.is_none());
        let (located, patched) = locate_hunks(
            "fn main() {}\n",
            &[Hunk {
                anchor: Some("fn main".into()),
                after: "fn main() { run() }".into(),
                ..Hunk::default()
            }],
        );
        assert_eq!(located[0].line, Some(1));
        assert!(patched.is_none());
    }

    #[test]
    fn paths_stay_inside_the_project() {
        let root = std::env::temp_dir().join(format!("fp-root-{}", std::process::id()));
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/a.rs"), "x").unwrap();
        let file = resolve_in_root(&root, "src/a.rs").unwrap();
        assert!(file.is_file(), "{}", file.display());
        assert!(resolve_in_root(&root, "src/new.rs").is_ok());
        assert!(resolve_in_root(&root, "../etc/passwd").is_err());
        assert!(resolve_in_root(&root, "/etc/passwd").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/etc", root.join("escape")).unwrap();
            assert!(resolve_in_root(&root, "escape/passwd").is_err());
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn legacy_entries_read_as_full_changes() {
        let change: FileChange =
            serde_json::from_str(r#"{"content":"x","language":"rust","changeType":"modify"}"#)
                .unwrap();
        assert_eq!(change.level(), state::ChangeLevel::Full);
        let intent: FileChange = serde_json::from_str(r#"{"summary":"Add a flag"}"#).unwrap();
        assert_eq!(intent.level(), state::ChangeLevel::Intent);
        assert_eq!(intent.change_type, "edit");
        assert_eq!(state::normalize_change_type("Modified"), "edit");
    }
}
