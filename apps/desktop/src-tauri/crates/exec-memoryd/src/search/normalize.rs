//! Query token normalization (camelCase, snake_case, kebab-case, path parts).

/// Normalize a text string into an expanded set of search tokens.
pub fn tokenize_query(input: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    for raw_part in input.split(|c: char| {
        c.is_whitespace() || c == '/' || c == '\\' || c == '.' || c == ':' || c == '"' || c == '\''
    }) {
        if raw_part.is_empty() {
            continue;
        }

        // Add the whole token lowercase
        let lower = raw_part.to_lowercase();
        if !tokens.contains(&lower) {
            tokens.push(lower);
        }

        // Split snake_case and kebab-case
        for sub in raw_part.split(['_', '-']) {
            let sub_lower = sub.to_lowercase();
            if !sub_lower.is_empty() && !tokens.contains(&sub_lower) {
                tokens.push(sub_lower);
            }
            // Split camelCase within subtoken
            split_camel_case(sub, &mut tokens);
        }
    }
    tokens
}

fn split_camel_case(s: &str, out: &mut Vec<String>) {
    let mut current = String::new();
    let mut prev_is_lower = false;

    for ch in s.chars() {
        if ch.is_uppercase() && prev_is_lower && !current.is_empty() {
            let term = current.to_lowercase();
            if !out.contains(&term) {
                out.push(term);
            }
            current.clear();
        }
        prev_is_lower = ch.is_lowercase();
        current.push(ch);
    }

    if !current.is_empty() {
        let term = current.to_lowercase();
        if !out.contains(&term) {
            out.push(term);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_tokenize_query() {
        let tokens = tokenize_query("ConsoleAppLayout /path/to/file_name.rs");
        assert!(tokens.contains(&"consoleapplayout".to_string()));
        assert!(tokens.contains(&"console".to_string()));
        assert!(tokens.contains(&"app".to_string()));
        assert!(tokens.contains(&"layout".to_string()));
        assert!(tokens.contains(&"file".to_string()));
        assert!(tokens.contains(&"name".to_string()));
        assert!(tokens.contains(&"rs".to_string()));
    }
}
