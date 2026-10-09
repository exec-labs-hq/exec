//! The one memory shape every door shares, and the one place it is tidied and validated.

use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

use crate::types::MemoryScopeKind;

pub const TITLE_MAX: usize = 80;
pub const LINE_MAX: usize = 240;
pub const LINES_MAX: usize = 12;
pub const BODY_MAX: usize = 2000;
pub const LABELS_MAX: usize = 4;
pub const LABEL_MAX: usize = 32;
pub const APPLIES_MAX: usize = 200;
pub const REFS_MAX: usize = 8;
pub const REF_MAX: usize = 300;

/// A draft as it arrives from an agent, the UI or the writer, before tidying.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RawDraft {
    pub title: String,
    pub lines: Vec<String>,
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(default)]
    pub applies_when: Option<String>,
    #[serde(default)]
    pub refs: Vec<String>,
    pub scope_kind: MemoryScopeKind,
    #[serde(default)]
    pub scope_id: Option<String>,
}

/// A tidied, validated draft. Only `MemoryDraft::tidy` builds one.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemoryDraft {
    pub title: String,
    pub lines: Vec<String>,
    pub labels: Vec<String>,
    pub applies_when: Option<String>,
    pub refs: Vec<String>,
    pub scope_kind: MemoryScopeKind,
    pub scope_id: Option<String>,
}

impl MemoryDraft {
    /// Trim, normalize, split, slugify and validate. The error text is shown to
    /// the agent verbatim, so it says what to fix.
    pub fn tidy(raw: RawDraft) -> Result<Self, String> {
        let title = clean_line(&raw.title);
        if title.is_empty() {
            return Err("title is required".into());
        }
        if title.chars().count() > TITLE_MAX {
            return Err(format!("title must be at most {TITLE_MAX} characters"));
        }

        let lines = tidy_lines(&raw.lines)?;

        let mut labels: Vec<String> = raw
            .labels
            .iter()
            .map(|l| slugify_label(l))
            .filter(|l| !l.is_empty())
            .collect();
        labels.sort();
        labels.dedup();
        if labels.len() > LABELS_MAX {
            return Err(format!("use at most {LABELS_MAX} labels"));
        }

        let applies_when = match raw.applies_when.as_deref().map(clean_line) {
            Some(text) if !text.is_empty() => {
                if text.chars().count() > APPLIES_MAX {
                    return Err(format!(
                        "applies_when must be at most {APPLIES_MAX} characters"
                    ));
                }
                Some(text)
            }
            _ => None,
        };

        let mut refs: Vec<String> = Vec::new();
        for item in &raw.refs {
            let cleaned = clean_line(item);
            if cleaned.is_empty() || refs.contains(&cleaned) {
                continue;
            }
            if cleaned.chars().count() > REF_MAX {
                return Err(format!(
                    "each reference must be at most {REF_MAX} characters"
                ));
            }
            refs.push(cleaned);
        }
        if refs.len() > REFS_MAX {
            return Err(format!("use at most {REFS_MAX} references"));
        }

        let scope_id = if raw.scope_kind == MemoryScopeKind::Project {
            raw.scope_id
                .map(|id| id.trim().to_string())
                .filter(|id| !id.is_empty())
        } else {
            None
        };
        if raw.scope_kind == MemoryScopeKind::Project && scope_id.is_none() {
            return Err("choose a project for this memory".into());
        }

        Ok(Self {
            title,
            lines,
            labels,
            applies_when,
            refs,
            scope_kind: raw.scope_kind,
            scope_id,
        })
    }

    /// The stored body: the lines joined by newlines.
    pub fn body(&self) -> String {
        self.lines.join("\n")
    }
}

/// NFKC, drop control characters, collapse every run of whitespace to one space.
fn clean_line(text: &str) -> String {
    let normalized: String = text
        .nfkc()
        .filter(|c| !c.is_control() || c.is_whitespace())
        .collect();
    normalized.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Lowercase slug `^[a-z0-9][a-z0-9-]{0,31}$`, or empty when nothing usable remains.
pub fn slugify_label(label: &str) -> String {
    let mut slug = String::new();
    let mut pending_dash = false;
    for c in label.nfkc().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            if pending_dash && !slug.is_empty() {
                slug.push('-');
            }
            pending_dash = false;
            slug.push(c);
        } else {
            pending_dash = true;
        }
    }
    slug.chars()
        .take(LABEL_MAX)
        .collect::<String>()
        .trim_end_matches('-')
        .to_string()
}

fn tidy_lines(raw: &[String]) -> Result<Vec<String>, String> {
    let mut lines: Vec<String> = Vec::new();
    // Inside a ``` fence (an ASCII diagram, a command block) spacing is the
    // content, so it is kept and never re-flowed into sentences.
    let mut in_fence = false;
    for entry in raw {
        for piece in entry.split('\n') {
            let cleaned = clean_line(piece);
            if cleaned.starts_with("```") {
                in_fence = !in_fence;
                lines.push(cleaned);
                continue;
            }
            if in_fence {
                let kept: String = piece
                    .chars()
                    .filter(|c| !c.is_control() || *c == '\t')
                    .collect::<String>()
                    .replace('\t', "    ")
                    .trim_end()
                    .to_string();
                if kept.trim().is_empty() {
                    continue;
                }
                if kept.chars().count() > LINE_MAX {
                    return Err(format!(
                        "diagram lines must be at most {LINE_MAX} characters"
                    ));
                }
                lines.push(kept);
                continue;
            }
            if cleaned.is_empty() {
                continue;
            }
            if cleaned.chars().count() <= LINE_MAX {
                lines.push(cleaned);
            } else {
                lines.extend(split_sentences(&cleaned)?);
            }
        }
    }
    if in_fence {
        return Err("close the ``` block".into());
    }
    if lines.is_empty() {
        return Err("at least one line is required".into());
    }
    if lines.len() > LINES_MAX {
        return Err(format!("use at most {LINES_MAX} lines"));
    }
    let total: usize = lines.iter().map(|l| l.chars().count()).sum::<usize>() + lines.len() - 1;
    if total > BODY_MAX {
        return Err(format!(
            "the lines must total at most {BODY_MAX} characters"
        ));
    }
    Ok(lines)
}

/// Split a long paragraph on sentence boundaries into lines of at most `LINE_MAX`.
fn split_sentences(text: &str) -> Result<Vec<String>, String> {
    let mut sentences: Vec<String> = Vec::new();
    let mut current = String::new();
    let chars: Vec<char> = text.chars().collect();
    for (i, c) in chars.iter().enumerate() {
        current.push(*c);
        let ends =
            matches!(c, '.' | '!' | '?') && chars.get(i + 1).is_none_or(|n| n.is_whitespace());
        if ends {
            sentences.push(current.trim().to_string());
            current.clear();
        }
    }
    if !current.trim().is_empty() {
        sentences.push(current.trim().to_string());
    }

    let mut lines: Vec<String> = Vec::new();
    for sentence in sentences {
        if sentence.chars().count() > LINE_MAX {
            return Err(format!(
                "a sentence is longer than {LINE_MAX} characters, shorten it"
            ));
        }
        match lines.last_mut() {
            Some(last) if last.chars().count() + 1 + sentence.chars().count() <= LINE_MAX => {
                last.push(' ');
                last.push_str(&sentence);
            }
            _ => lines.push(sentence),
        }
    }
    Ok(lines)
}

#[cfg(test)]
#[path = "draft_tests.rs"]
mod tests;
