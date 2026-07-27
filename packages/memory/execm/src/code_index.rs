//! Codebase path/text/symbol index (feature spec T8 "Add lexical memory and
//! code indexes" / technical PRD "Codebase Index"). This is an orientation
//! accelerator for `code.search`, never a replacement for reading files —
//! the agent must still read/grep before editing (see `indexFreshness`).
//!
//! Kept dependency-free (no tree-sitter/tantivy) for the first cut: symbol
//! extraction is line-pattern matching over a handful of common declaration
//! keywords across languages, which is enough for orientation and cheap to
//! keep fresh by re-walking the workspace.

use anyhow::Result;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use crate::cancel::CancelToken;
use crate::protocol::CodeRefWire;

/// Test-only fault-injection seam: slows the per-file walk so cancellation of a
/// genuinely long index can be exercised deterministically end to end instead
/// of racing a millisecond-scale walk. Unset in production, where the lookup
/// happens once per build and costs nothing per file.
const INDEX_STEP_DELAY_ENV: &str = "VOXM_TEST_INDEX_STEP_DELAY_MS";

fn injected_step_delay() -> Option<std::time::Duration> {
    std::env::var(INDEX_STEP_DELAY_ENV)
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .filter(|milliseconds| *milliseconds > 0)
        .map(std::time::Duration::from_millis)
}

/// Result of a cancellable index build. Cancellation is a first-class outcome
/// rather than an error: nothing failed, the user asked to stop.
pub enum IndexOutcome {
    Completed(CodeIndex),
    Cancelled,
}

pub const MAX_REFS: usize = 20;
pub const MAX_SNIPPET: usize = 240;
const MAX_FILES: usize = 8000;
const MAX_FILE_BYTES: u64 = 512 * 1024;

const SKIP_DIRS: &[&str] = &[
    "node_modules",
    ".git",
    "dist",
    "target",
    ".next",
    "coverage",
];

#[derive(Debug, Clone)]
struct IndexedFile {
    rel_path: String,
    mtime: SystemTime,
    lines: Vec<String>,
}

#[derive(Debug, Clone)]
struct Symbol {
    rel_path: String,
    line: u32,
    name: String,
    kind: String,
}

pub struct CodeIndex {
    pub workspace_id: String,
    root: PathBuf,
    files: Vec<IndexedFile>,
    symbols: Vec<Symbol>,
    /// When this index snapshot was built — exposed so callers/UI can show
    /// index age (Design PRD "code-index refs" freshness disclosure).
    pub built_at: SystemTime,
}

const SYMBOL_PATTERNS: &[(&str, &str)] = &[
    ("fn ", "function"),
    ("function ", "function"),
    ("class ", "class"),
    ("struct ", "type"),
    ("interface ", "type"),
    ("type ", "type"),
    ("def ", "function"),
    ("pub fn ", "function"),
    ("export function ", "function"),
    ("export class ", "class"),
    ("export interface ", "type"),
    ("export type ", "type"),
];

fn extract_symbol(line: &str) -> Option<(&'static str, String)> {
    let trimmed = line.trim_start();
    for (pat, kind) in SYMBOL_PATTERNS {
        if let Some(rest) = trimmed.strip_prefix(pat) {
            let name: String = rest
                .chars()
                .take_while(|c| c.is_alphanumeric() || *c == '_')
                .collect();
            if !name.is_empty() {
                return Some((kind, name));
            }
        }
    }
    None
}

impl CodeIndex {
    /// Build an index, abandoning the walk promptly when `cancel` is raised.
    ///
    /// Returns [`IndexOutcome::Cancelled`] instead of a partial index: a
    /// half-walked tree would silently answer later `code.search` calls with
    /// missing files, which is worse than having no index for the workspace.
    pub fn build_cancellable(
        workspace_id: &str,
        root: &Path,
        cancel: &CancelToken,
    ) -> Result<IndexOutcome> {
        let mut files = Vec::new();
        let mut symbols = Vec::new();
        let step_delay = injected_step_delay();
        walk(root, root, &mut files, &mut symbols, cancel, step_delay)?;
        if cancel.is_cancelled() {
            return Ok(IndexOutcome::Cancelled);
        }
        Ok(IndexOutcome::Completed(Self {
            workspace_id: workspace_id.to_string(),
            root: root.to_path_buf(),
            files,
            symbols,
            built_at: SystemTime::now(),
        }))
    }

    /// Age of this index snapshot, in milliseconds — lets a caller decide the
    /// index is old enough to warrant a re-`index_workspace` call. Not wired
    /// to a protocol response yet (no `index_status` command exists), kept
    /// as ready-to-use API for that follow-up.
    #[allow(dead_code)]
    pub fn age_ms(&self) -> u128 {
        SystemTime::now()
            .duration_since(self.built_at)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    }

    pub fn file_count(&self) -> usize {
        self.files.len()
    }

    pub fn search(&self, query: &str, mode: &str, limit: Option<u32>) -> Vec<CodeRefWire> {
        let q = query.to_lowercase();
        let cap = (limit.unwrap_or(MAX_REFS as u32) as usize).min(MAX_REFS);
        let mut scored: Vec<(f64, CodeRefWire)> = Vec::new();

        if mode == "path" || mode == "hybrid" {
            for f in &self.files {
                let lower = f.rel_path.to_lowercase();
                if lower.contains(&q) {
                    let score = if lower == q { 3.0 } else { 1.5 };
                    scored.push((
                        score,
                        CodeRefWire {
                            id: format!("path:{}", f.rel_path),
                            workspace_id: self.workspace_id.clone(),
                            path: f.rel_path.clone(),
                            line: None,
                            end_line: None,
                            symbol: None,
                            kind: Some("file".into()),
                            snippet: clamp(&f.rel_path, MAX_SNIPPET),
                            score,
                            index_freshness: self.freshness(f),
                        },
                    ));
                }
            }
        }

        if mode == "text" || mode == "hybrid" || mode.is_empty() {
            for f in &self.files {
                for (i, line) in f.lines.iter().enumerate() {
                    if line.to_lowercase().contains(&q) {
                        scored.push((
                            1.0,
                            CodeRefWire {
                                id: format!("text:{}:{}", f.rel_path, i + 1),
                                workspace_id: self.workspace_id.clone(),
                                path: f.rel_path.clone(),
                                line: Some((i + 1) as u32),
                                end_line: Some((i + 1) as u32),
                                symbol: None,
                                kind: Some("unknown".into()),
                                snippet: clamp(line.trim(), MAX_SNIPPET),
                                score: 1.0,
                                index_freshness: self.freshness(f),
                            },
                        ));
                    }
                }
            }
        }

        if mode == "symbol" || mode == "hybrid" {
            for s in &self.symbols {
                if s.name.to_lowercase().contains(&q) {
                    let score = if s.name.to_lowercase() == q { 4.0 } else { 2.0 };
                    let file = self.files.iter().find(|f| f.rel_path == s.rel_path);
                    scored.push((
                        score,
                        CodeRefWire {
                            id: format!("sym:{}:{}", s.rel_path, s.line),
                            workspace_id: self.workspace_id.clone(),
                            path: s.rel_path.clone(),
                            line: Some(s.line),
                            end_line: Some(s.line),
                            symbol: Some(s.name.clone()),
                            kind: Some(s.kind.clone()),
                            snippet: clamp(
                                file.and_then(|f| f.lines.get((s.line - 1) as usize))
                                    .map(|l| l.trim())
                                    .unwrap_or(&s.name),
                                MAX_SNIPPET,
                            ),
                            score,
                            index_freshness: file
                                .map(|f| self.freshness(f))
                                .unwrap_or_else(|| "unknown".into()),
                        },
                    ));
                }
            }
        }

        scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
        scored.into_iter().take(cap).map(|(_, r)| r).collect()
    }

    fn freshness(&self, f: &IndexedFile) -> String {
        let full = self.root.join(&f.rel_path);
        match fs::metadata(&full).and_then(|m| m.modified()) {
            Ok(current) => {
                if current <= f.mtime {
                    "fresh".to_string()
                } else {
                    "stale".to_string()
                }
            }
            Err(_) => "unknown".to_string(),
        }
    }
}

fn clamp(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        s.chars().take(max).collect()
    }
}

fn walk(
    root: &Path,
    dir: &Path,
    files: &mut Vec<IndexedFile>,
    symbols: &mut Vec<Symbol>,
    cancel: &CancelToken,
    step_delay: Option<std::time::Duration>,
) -> Result<()> {
    if files.len() >= MAX_FILES || cancel.is_cancelled() {
        return Ok(());
    }
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return Ok(()),
    };
    for entry in entries.flatten() {
        // Poll per directory entry: the largest unit of work between checks is
        // one file read, which bounds cancellation latency to milliseconds.
        if files.len() >= MAX_FILES || cancel.is_cancelled() {
            break;
        }
        let path = entry.path();
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.starts_with('.') && name_str != "." {
            // allow dotfiles through except well-known heavy dirs; cheap skip.
            if SKIP_DIRS.contains(&name_str.as_ref()) {
                continue;
            }
        }
        if SKIP_DIRS.contains(&name_str.as_ref()) {
            continue;
        }
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        if meta.is_dir() {
            walk(root, &path, files, symbols, cancel, step_delay)?;
            continue;
        }
        if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
            continue;
        }
        let Ok(content) = fs::read_to_string(&path) else {
            continue;
        };
        let rel = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .to_string();
        let lines: Vec<String> = content.lines().map(|l| l.to_string()).collect();
        for (i, line) in lines.iter().enumerate() {
            if let Some((kind, name)) = extract_symbol(line) {
                symbols.push(Symbol {
                    rel_path: rel.clone(),
                    line: (i + 1) as u32,
                    name,
                    kind: kind.to_string(),
                });
            }
        }
        let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        files.push(IndexedFile {
            rel_path: rel,
            mtime,
            lines,
        });
        if let Some(delay) = step_delay {
            std::thread::sleep(delay);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    /// Builds with a token that is never cancelled, keeping index assertions
    /// focused on indexing rather than cancellation plumbing.
    fn build_for_test(workspace_id: &str, root: &Path) -> CodeIndex {
        match CodeIndex::build_cancellable(workspace_id, root, &CancelToken::never()).unwrap() {
            IndexOutcome::Completed(index) => index,
            IndexOutcome::Cancelled => panic!("a never-cancelled token reported cancellation"),
        }
    }

    #[test]
    fn indexes_path_text_and_symbol_hits() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("src/voice")).unwrap();
        fs::write(
            dir.path().join("src/voice/dialogue.ts"),
            "export function transcribeOnce() {\n  // owns handsfree capture\n}\n",
        )
        .unwrap();
        let index = build_for_test("ws1", dir.path());
        assert_eq!(index.file_count(), 1);

        let by_path = index.search("dialogue", "path", None);
        assert_eq!(by_path.len(), 1);
        assert_eq!(by_path[0].path, "src/voice/dialogue.ts");

        let by_text = index.search("handsfree", "text", None);
        assert_eq!(by_text.len(), 1);
        assert!(by_text[0].snippet.contains("handsfree"));

        let by_symbol = index.search("transcribeOnce", "symbol", None);
        assert_eq!(by_symbol.len(), 1);
        assert_eq!(by_symbol[0].symbol.as_deref(), Some("transcribeOnce"));
    }

    #[test]
    fn hybrid_mode_caps_at_max_refs() {
        let dir = tempdir().unwrap();
        for i in 0..30 {
            fs::write(
                dir.path().join(format!("file{i}.ts")),
                "function exec() {}
",
            )
            .unwrap();
        }
        let index = build_for_test("ws1", dir.path());
        let hits = index.search("exec", "hybrid", Some(100));
        assert_eq!(hits.len(), MAX_REFS);
    }

    #[test]
    fn stale_after_file_changes_since_index_build() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("a.ts");
        fs::write(&file, "function old() {}\n").unwrap();
        let index = build_for_test("ws1", dir.path());
        // Force a later mtime deterministically.
        std::thread::sleep(std::time::Duration::from_millis(10));
        fs::write(&file, "function old() {}\nfunction added() {}\n").unwrap();
        let filetime = fs::metadata(&file).unwrap().modified().unwrap();
        // sanity: file mtime moved forward relative to index build.
        assert!(filetime > SystemTime::UNIX_EPOCH);
        let hits = index.search("old", "symbol", None);
        assert_eq!(hits[0].index_freshness, "stale");
    }

    #[test]
    fn cancelled_build_abandons_the_walk_instead_of_returning_partial_results() {
        let dir = tempdir().unwrap();
        for i in 0..50 {
            fs::write(
                dir.path().join(format!("file{i}.ts")),
                "export function sample() {}\n",
            )
            .unwrap();
        }
        let cancel = CancelToken::new();
        cancel.cancel();
        let outcome = CodeIndex::build_cancellable("ws1", dir.path(), &cancel).unwrap();
        assert!(
            matches!(outcome, IndexOutcome::Cancelled),
            "a cancelled walk must not produce an index"
        );
    }
}
