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
        if scheme || lowered == "authorization" || is_dangling_secret_name(word) {
            redact_next = 1;
            cleaned.push(word.to_string());
            continue;
        }
        cleaned.push(clean_word(word));
    }
    truncate(&cleaned.join(" "), max_chars)
}

/// Punctuation that can wrap a word in prose, logs, or JSON.
fn is_wrapper(character: char) -> bool {
    !character.is_alphanumeric() && !matches!(character, '_' | '-')
}

/// A secret name: a listed name, or an environment-style key ending in one.
fn is_secret_name(name: &str) -> bool {
    let name = name
        .trim_matches(is_wrapper)
        .trim_start_matches('-')
        .to_ascii_lowercase();
    SECRET_NAMES.contains(&name.as_str())
        || ["_", "-"].iter().any(|join| {
            ["key", "token", "secret", "password"]
                .iter()
                .any(|tail| name.ends_with(&format!("{join}{tail}")))
        })
}

/// `password:` or `"token":` alone, so the value is the next word.
fn is_dangling_secret_name(word: &str) -> bool {
    word.strip_suffix([':', '='])
        .or_else(|| word.strip_suffix("\":"))
        .is_some_and(is_secret_name)
}

fn clean_word(word: &str) -> String {
    let word = strip_url_credentials(word);
    if let Some(redacted) = redact_known_key(&word) {
        return redacted;
    }
    for separator in ['=', ':'] {
        if let Some((name, value)) = word.split_once(separator) {
            if !value.is_empty() && !value.starts_with("//") && is_secret_name(name) {
                return format!("{name}{separator}{REDACTED}");
            }
        }
    }
    word
}

/// A word that is a known key format, possibly wrapped in quotes, backticks,
/// or brackets, and followed by punctuation. Wrapping is kept.
fn redact_known_key(word: &str) -> Option<String> {
    let start = word.find(|character: char| !is_wrapper(character))?;
    let body = &word[start..];
    if !SECRET_PREFIXES
        .iter()
        .any(|prefix| body.starts_with(prefix))
    {
        return None;
    }
    let end = body.trim_end_matches(is_wrapper).len();
    Some(format!("{}{REDACTED}{}", &word[..start], &body[end..]))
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
#[path = "sanitize_tests.rs"]
mod tests;
