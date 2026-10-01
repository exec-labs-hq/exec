//! Sanitized FTS5 expression builder for the Porter index.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QueryMode {
    And,
    Or,
}

/// Build an exact, stem-aware FTS expression from already-normalized terms.
///
/// Prefix wildcards are intentionally absent: migration 0014 uses the Porter
/// tokenizer, so `installing` and `install` share a stem without broadening
/// a query to unrelated prefixes.
pub fn build_fts5_query(terms: &[String], mode: QueryMode) -> Option<String> {
    let clean_terms = terms
        .iter()
        .map(|term| {
            term.chars()
                .filter(|character| character.is_alphanumeric() || *character == '_')
                .collect::<String>()
        })
        .filter(|term| term.len() >= 2)
        .map(|term| format!("\"{term}\""))
        .collect::<Vec<_>>();
    if clean_terms.is_empty() {
        return None;
    }
    let separator = match mode {
        QueryMode::And => " AND ",
        QueryMode::Or => " OR ",
    };
    Some(clean_terms.join(separator))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_build_fts5_query() {
        let q = build_fts5_query(
            &["consoleapplayout".into(), "error".into(), "404".into()],
            QueryMode::And,
        );
        assert!(q.is_some());
        let str = q.unwrap();
        assert!(str.contains("\"consoleapplayout\""));
        assert!(str.contains("\"error\""));
        assert!(str.contains("\"404\""));
        assert!(str.contains(" AND "));
    }

    #[test]
    fn test_empty_query() {
        assert!(build_fts5_query(&[], QueryMode::And).is_none());
        assert!(build_fts5_query(&["-".into()], QueryMode::And).is_none());
    }
}
