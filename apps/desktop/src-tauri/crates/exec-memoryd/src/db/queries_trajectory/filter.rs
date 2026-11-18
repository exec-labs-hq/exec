//! Which sessions a list request selects: scope filters and free-text search.

use rusqlite::ToSql;

use crate::db::trajectory_search::SearchIndex;

/// Longest search text read; the rest is ignored rather than refused.
const MAX_QUERY_CHARS: usize = 200;
/// Most words searched. Each narrows the match, so more adds cost, not meaning.
const MAX_TERMS: usize = 8;
const MAX_TERM_CHARS: usize = 64;

/// The scope and search a session list applies. Unset fields select everything.
#[derive(Debug, Default, Clone, Copy)]
pub struct TrajectoryFilter<'a> {
    pub project_id: Option<&'a str>,
    pub harness_id: Option<&'a str>,
    pub outcome: Option<&'a str>,
    /// Free text matched against titles, session ids, agents and event text.
    pub query: Option<&'a str>,
}

impl TrajectoryFilter<'_> {
    /// Appends one `AND ...` condition per set field, binding values in order.
    pub(super) fn push_conditions(
        &self,
        sql: &mut String,
        params: &mut Vec<Box<dyn ToSql>>,
        index: SearchIndex,
    ) {
        if let Some(project_id) = self.project_id {
            let canonical = crate::scope::resolve_memory_scope(project_id)
                .unwrap_or_else(|| project_id.to_string());
            sql.push_str(" AND t.project_id = ?");
            params.push(Box::new(canonical));
        }
        if let Some(harness_id) = self.harness_id {
            sql.push_str(" AND t.harness_id = ?");
            params.push(Box::new(harness_id.to_string()));
        }
        if let Some(outcome) = self.outcome {
            sql.push_str(" AND t.outcome = ?");
            params.push(Box::new(outcome.to_string()));
        }
        if let Some(text) = self.query.and_then(search_text) {
            // `lower()` folds ASCII only, so the bound text is folded the same way.
            let mut any = vec![
                "instr(lower(t.title), ?) > 0",
                "instr(lower(t.native_session_id), ?) > 0",
                "instr(lower(t.harness_id), ?) > 0",
            ];
            for _ in 0..any.len() {
                params.push(Box::new(text.clone()));
            }
            // Event text is the only place a message, error or command is searchable.
            if let Some(expression) = fts_expression(&text) {
                // Revision history remains indexed, but only the current event
                // can match. This also makes results stable across reindexing.
                any.push(match index {
                    SearchIndex::Standalone => {
                        "t.id IN (SELECT e.trajectory_id FROM trajectory_fts
                        JOIN trajectory_events e ON e.id = trajectory_fts.event_id
                        WHERE e.is_active = 1 AND trajectory_fts MATCH ?)"
                    }
                    SearchIndex::External => {
                        "t.id IN (SELECT e.trajectory_id FROM trajectory_search
                        JOIN trajectory_search_map m ON m.seq = trajectory_search.rowid
                        JOIN trajectory_events e ON e.id = m.event_id
                        WHERE e.is_active = 1 AND trajectory_search MATCH ?)"
                    }
                });
                params.push(Box::new(expression));
            }
            sql.push_str(&format!(" AND ({})", any.join(" OR ")));
        }
    }
}

/// The trimmed, bounded, ASCII-lowercased search text, or `None` when blank.
fn search_text(raw: &str) -> Option<String> {
    let text: String = raw.trim().chars().take(MAX_QUERY_CHARS).collect();
    let text = text.trim().to_ascii_lowercase();
    (!text.is_empty()).then_some(text)
}

/// A safe FTS5 expression for typed text: every word is a quoted literal, so words
/// such as `AND` or `NEAR` and punctuation can never act as operators or break the
/// parse. Words must all match; the last is a prefix so results follow typing.
fn fts_expression(text: &str) -> Option<String> {
    let mut terms: Vec<String> = text
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .take(MAX_TERMS)
        .map(|word| {
            format!(
                "\"{}\"",
                word.chars().take(MAX_TERM_CHARS).collect::<String>()
            )
        })
        .collect();
    terms.last_mut()?.push('*');
    Some(terms.join(" "))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_word_is_a_literal_and_the_last_is_a_prefix() {
        assert_eq!(fts_expression("fix auth").unwrap(), "\"fix\" \"auth\"*");
    }

    #[test]
    fn operators_and_punctuation_cannot_reach_the_parser() {
        assert_eq!(
            fts_expression("a\" OR b* NEAR(c) col:x -y").unwrap(),
            "\"a\" \"OR\" \"b\" \"NEAR\" \"c\" \"col\" \"x\" \"y\"*"
        );
    }

    #[test]
    fn text_without_a_word_has_no_expression() {
        assert!(fts_expression("").is_none());
        assert!(fts_expression("-- \" * ()").is_none());
    }

    #[test]
    fn length_and_word_count_are_bounded() {
        let many = (0..20)
            .map(|n| format!("w{n}"))
            .collect::<Vec<_>>()
            .join(" ");
        assert_eq!(
            fts_expression(&many).unwrap().matches('"').count(),
            MAX_TERMS * 2
        );
        let long = "x".repeat(500);
        let term = fts_expression(&long).unwrap();
        assert_eq!(term.len(), MAX_TERM_CHARS + 3);
        assert_eq!(search_text(&long).unwrap().len(), MAX_QUERY_CHARS);
    }

    #[test]
    fn blank_text_is_no_search() {
        assert!(search_text("   ").is_none());
        assert_eq!(search_text("  Fix Auth ").unwrap(), "fix auth");
    }
}
