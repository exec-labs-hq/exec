//! Optional local-dev `.env` synchronization (`EXEC_ENV_FILE`) when OSS mode is active.

use std::fs;
use std::io;
use std::path::Path;

const MAX_ENV_FILE_BYTES: u64 = 256 * 1024;
const GEMINI_KEY: &str = "GOOGLE_GEMINI_API_KEY";
const OPENROUTER_KEY: &str = "OPENROUTER_API_KEY";
/// Fallback names the Go API also reads for Gemini. Leaving a stale one behind would bring a removed key
/// back on the next API start, so they are rewritten with the primary but never appended.
const GEMINI_ALIASES: [&str; 2] = ["GEMINI_API_KEY", "GOOGLE_API_KEY"];

pub fn sync_configured_env_file(oss_mode: bool, gemini: Option<&str>, openrouter: Option<&str>) {
    if !oss_mode {
        return;
    }
    let Some(raw_path) = std::env::var_os("EXEC_ENV_FILE").filter(|val| !val.is_empty()) else {
        return;
    };
    let path = Path::new(&raw_path);
    if !fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_file()) {
        return;
    }
    if let Err(error) = update_env_file(path, gemini, openrouter) {
        tracing::warn!(
            target: "oss",
            kind = ?error.kind(),
            "could not update EXEC_ENV_FILE"
        );
    }
}

pub fn update_env_file(
    path: &Path,
    gemini: Option<&str>,
    openrouter: Option<&str>,
) -> io::Result<()> {
    validate_value(gemini)?;
    validate_value(openrouter)?;

    let meta = fs::symlink_metadata(path)?;
    if !meta.file_type().is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "EXEC_ENV_FILE must be a regular file",
        ));
    }
    if meta.len() > MAX_ENV_FILE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "EXEC_ENV_FILE exceeds size limit",
        ));
    }

    let original = fs::read_to_string(path)?;
    let updated = rewrite_env_contents(&original, gemini, openrouter)?;
    super::store::write_private_atomic(path, updated.as_bytes())
}

fn validate_value(value: Option<&str>) -> io::Result<()> {
    if value.is_some_and(|text| super::store::normalize_key(text).is_none()) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "env value exceeds the API key limit or contains control characters",
        ));
    }
    Ok(())
}

fn format_env_value(value: Option<&str>) -> String {
    let Some(text) = value.map(str::trim).filter(|s| !s.is_empty()) else {
        return String::new();
    };
    let safe_unquoted = text.bytes().all(|b| {
        b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':' | b'/' | b'+' | b'=')
    });
    if safe_unquoted {
        return text.to_owned();
    }
    if !text.contains('\'') {
        return format!("'{text}'");
    }
    let mut escaped = String::with_capacity(text.len() + 4);
    escaped.push('"');
    for ch in text.chars() {
        if matches!(ch, '\\' | '"' | '$' | '`') {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    escaped.push('"');
    escaped
}

/// Returns `(prefix_through_equals, key_name)` for active `KEY=...` or `export KEY=...` lines.
fn parse_assignment_prefix(line: &str) -> Option<(&str, &str)> {
    let leading_ws = line.len() - line.trim_start_matches([' ', '\t']).len();
    let trimmed = &line[leading_ws..];
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return None;
    }
    let key_offset = match trimmed.strip_prefix("export") {
        Some(rest) if rest.starts_with([' ', '\t']) => {
            let ws_after = rest.len() - rest.trim_start_matches([' ', '\t']).len();
            leading_ws + "export".len() + ws_after
        }
        _ => leading_ws,
    };
    let eq_rel = line[key_offset..].find('=')?;
    let eq_idx = key_offset + eq_rel;
    let key = line[key_offset..eq_idx].trim_end_matches([' ', '\t']);
    if key.is_empty() {
        return None;
    }
    Some((&line[..=eq_idx], key))
}

pub(crate) fn rewrite_env_contents(
    original: &str,
    gemini: Option<&str>,
    openrouter: Option<&str>,
) -> io::Result<String> {
    validate_value(gemini)?;
    validate_value(openrouter)?;

    let formatted_gemini = format_env_value(gemini);
    let formatted_openrouter = format_env_value(openrouter);
    let newline = if original.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let had_trailing_newline = original.ends_with('\n');

    let mut raw_lines: Vec<&str> = if original.is_empty() {
        Vec::new()
    } else {
        original.split('\n').collect()
    };
    if had_trailing_newline {
        raw_lines.pop();
    }

    let mut seen_gemini = false;
    let mut seen_openrouter = false;
    let mut out_lines: Vec<String> = Vec::with_capacity(raw_lines.len() + 2);

    for raw in raw_lines {
        let (body, cr) = match raw.strip_suffix('\r') {
            Some(stripped) => (stripped, "\r"),
            None => (raw, ""),
        };
        match parse_assignment_prefix(body) {
            Some((prefix, GEMINI_KEY)) => {
                seen_gemini = true;
                out_lines.push(format!("{prefix}{formatted_gemini}{cr}"));
            }
            Some((prefix, alias)) if GEMINI_ALIASES.contains(&alias) => {
                out_lines.push(format!("{prefix}{formatted_gemini}{cr}"));
            }
            Some((prefix, OPENROUTER_KEY)) => {
                seen_openrouter = true;
                out_lines.push(format!("{prefix}{formatted_openrouter}{cr}"));
            }
            _ => out_lines.push(raw.to_owned()),
        }
    }

    let cr_for_appended = if newline == "\r\n" { "\r" } else { "" };
    let appended = !seen_gemini || !seen_openrouter;
    if !seen_gemini {
        out_lines.push(format!("{GEMINI_KEY}={formatted_gemini}{cr_for_appended}"));
    }
    if !seen_openrouter {
        out_lines.push(format!(
            "{OPENROUTER_KEY}={formatted_openrouter}{cr_for_appended}"
        ));
    }

    let mut joined = out_lines.join("\n");
    if (had_trailing_newline || appended) && !joined.is_empty() {
        joined.push('\n');
    }
    Ok(joined)
}
