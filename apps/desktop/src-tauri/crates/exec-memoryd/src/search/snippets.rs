//! Snippet and match explanation extraction.

/// Extract up to 3 matched terms between query tokens and content.
pub fn extract_why_matched(
    query_tokens: &[String],
    title: &str,
    body: &str,
    labels: &[String],
    applies_when: Option<&str>,
    refs: &[String],
) -> Vec<String> {
    let lower_title = title.to_lowercase();
    let lower_body = body.to_lowercase();
    let lower_labels = labels.join(" ").to_lowercase();
    let lower_applies_when = applies_when.unwrap_or_default().to_lowercase();
    let lower_refs = refs.join(" ").to_lowercase();

    let mut matches = Vec::new();
    for q in query_tokens {
        if q.len() < 2 {
            continue;
        }
        let reason = if lower_title.contains(q) {
            Some(q.clone())
        } else if lower_labels.contains(q) {
            Some(format!("label:{q}"))
        } else if lower_applies_when.contains(q) {
            Some(format!("applies_when:{q}"))
        } else if lower_refs.contains(q) {
            Some(format!("ref:{q}"))
        } else if lower_body.contains(q) {
            Some(q.clone())
        } else {
            None
        };
        if let Some(reason) = reason.filter(|reason| !matches.contains(reason)) {
            matches.push(reason);
            if matches.len() >= 3 {
                break;
            }
        }
    }

    if matches.is_empty() {
        vec!["lexical match".to_string()]
    } else {
        matches
    }
}
