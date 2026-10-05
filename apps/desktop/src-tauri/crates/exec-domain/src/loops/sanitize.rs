//! Making an observed error safe to store and show.
//!
//! The error text of Git, a harness, or a provider is shown to a person and
//! written to disk, so it must not carry a credential, and it should not
//! carry the person's home folder. Pure text in, pure text out: no I/O.

const REDACTED: &str = "[redacted]";

/// Prefixes of well-known secret formats. A word that starts with one is a key.
const SECRET_PREFIXES: &[&str] = &[
    "sk-",
    "ghp_",
    "gho_",
    "ghs_",
    "ghu_",
    "github_pat_",
    "glpat-",
    "xoxb-",
    "xoxp-",
    "AKIA",
    "AIza",
];

/// Names whose value, after `=` or `:`, is a credential.
const SECRET_NAMES: &[&str] = &[
    "token",
    "api_key",
    "apikey",
    "api-key",
    "secret",
    "password",
    "passwd",
    "authorization",
    "access_token",
];

/// Clean `raw` and cut it to at most `max_chars` characters.
///
/// Credentials in URLs, bearer tokens, `name=value` secrets, and known key
/// formats are removed, the home folder shows as `~`, control characters
/// become spaces, and runs of whitespace collapse.
pub fn sanitize_error(raw: &str, home: Option<&str>, max_chars: usize) -> String {
    let mut text: String = raw
        .chars()
        .map(|character| {
            if character.is_control() {
                ' '
            } else {
                character
            }
        })
        .collect();
    if let Some(home) = home.filter(|home| home.len() > 1) {
        text = text.replace(home, "~");
    }
    let words: Vec<&str> = text.split_whitespace().collect();
    let mut cleaned: Vec<String> = Vec::with_capacity(words.len());
    // How many following words are a credential.
    let mut redact_next = 0;
    for word in words {
        let lowered = word.trim_end_matches(':').to_ascii_lowercase();
        let scheme = matches!(lowered.as_str(), "bearer" | "basic");
        if redact_next > 0 {
            redact_next = if scheme && redact_next == 1 { 1 } else { 0 };
            cleaned.push(if scheme {
                word.to_string()
            } else {
                REDACTED.to_string()
            });
            continue;
        }
        if scheme || lowered == "authorization" {
            redact_next = 1;
            cleaned.push(word.to_string());
            continue;
        }
        cleaned.push(clean_word(word));
    }
    truncate(&cleaned.join(" "), max_chars)
}

fn clean_word(word: &str) -> String {
    let word = strip_url_credentials(word);
    if SECRET_PREFIXES
        .iter()
        .any(|prefix| word.starts_with(prefix))
    {
        return REDACTED.to_string();
    }
    for separator in ['=', ':'] {
        if let Some((name, value)) = word.split_once(separator) {
            let name = name
                .trim_start_matches(['-', '"', '\''])
                .to_ascii_lowercase();
            if !value.is_empty()
                && !value.starts_with("//")
                && SECRET_NAMES.contains(&name.as_str())
            {
                return format!(
                    "{}{separator}{REDACTED}",
                    &word[..name.len().min(word.len())]
                );
            }
        }
    }
    word
}

fn strip_url_credentials(word: &str) -> String {
    let Some(scheme_end) = word.find("://") else {
        return word.to_string();
    };
    let authority_start = scheme_end + 3;
    let rest = &word[authority_start..];
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    match rest[..authority_end].rfind('@') {
        Some(at) => format!("{}{}", &word[..authority_start], &rest[at + 1..]),
        None => word.to_string(),
    }
}

fn truncate(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let keep = max_chars.saturating_sub(1);
    let mut cut: String = text.chars().take(keep).collect();
    cut.push('…');
    cut
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_credentials_are_removed_but_the_host_stays() {
        let text = sanitize_error(
            "fatal: unable to access 'https://user:ghp_abc123@github.com/acme/repo.git/': 403",
            None,
            400,
        );
        assert!(!text.contains("ghp_abc123") && !text.contains("user:"));
        assert!(text.contains("github.com/acme/repo.git"));
    }

    #[test]
    fn bearer_tokens_and_authorization_values_are_removed() {
        let text = sanitize_error("401 Authorization: Bearer abc.def.ghi rejected", None, 400);
        assert!(!text.contains("abc.def.ghi"), "{text}");
        assert!(text.contains(REDACTED));
        let basic = sanitize_error("header authorization: Basic dXNlcjpwYXNz failed", None, 400);
        assert!(!basic.contains("dXNlcjpwYXNz"), "{basic}");
    }

    #[test]
    fn named_secrets_and_known_key_formats_are_removed() {
        let text = sanitize_error(
            "set --token=abc123 api_key:zzz and OPENAI sk-live-123456 then github_pat_11AAA",
            None,
            400,
        );
        for secret in ["abc123", "zzz", "sk-live-123456", "github_pat_11AAA"] {
            assert!(!text.contains(secret), "{secret} leaked in {text}");
        }
    }

    #[test]
    fn the_home_folder_shows_as_a_tilde_and_a_bare_slash_is_left_alone() {
        let text = sanitize_error("ENOENT /Users/ada/code/app/file", Some("/Users/ada"), 400);
        assert_eq!(text, "ENOENT ~/code/app/file");
        assert_eq!(sanitize_error("path /x", Some("/"), 400), "path /x");
    }

    #[test]
    fn control_characters_collapse_and_length_is_bounded_on_characters() {
        assert_eq!(sanitize_error("a\u{0}b\n\n  c\td", None, 400), "a b c d");
        let long = "é".repeat(500);
        let cut = sanitize_error(&long, None, 400);
        assert_eq!(cut.chars().count(), 400);
        assert!(cut.ends_with('…'));
    }

    #[test]
    fn plain_errors_pass_through_unchanged() {
        let text = "could not resolve host: github.com";
        assert_eq!(sanitize_error(text, None, 400), text);
    }
}
