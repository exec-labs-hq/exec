//! Safe pure-Rust parser for `~/.ssh/config` and bounded `Include` directives.
use super::types::SshConfigHostEntry;
use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

pub(super) const MAX_INCLUDE_DEPTH: usize = 4;
const MAX_CONFIG_BYTES: u64 = 256 * 1024;
pub(super) const MAX_FILES_VISITED: usize = 32;
#[derive(Default)]
struct RawBlock {
    aliases: Vec<String>,
    ignore: bool,
    hostname: Option<String>,
    user: Option<String>,
    port: Option<u16>,
    identity_file: Option<String>,
}
pub fn load_ssh_config_entries(home_root: &Path) -> Vec<SshConfigHostEntry> {
    let ssh_dir = home_root.join(".ssh");
    let mut visited = HashSet::new();
    let mut blocks = Vec::new();
    parse_file_recursive(
        &ssh_dir,
        home_root,
        &ssh_dir.join("config"),
        0,
        &mut visited,
        &mut blocks,
    );

    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for block in blocks.into_iter().filter(|b| !b.ignore) {
        for alias in block.aliases {
            if !is_safe_alias(&alias) || !seen.insert(alias.to_ascii_lowercase()) {
                continue;
            }
            let hostname = match &block.hostname {
                Some(h) if is_safe_token(h) => h.clone(),
                Some(_) => continue,
                None => alias.clone(),
            };
            let username = match &block.user {
                Some(u) if is_safe_token(u) => Some(u.clone()),
                Some(_) => continue,
                None => None,
            };
            let identity_file = match &block.identity_file {
                Some(p) => match normalize_identity_path(p, home_root, &ssh_dir) {
                    Some(clean) => Some(clean),
                    None => continue,
                },
                None => None,
            };
            out.push(SshConfigHostEntry {
                alias,
                hostname,
                username,
                port: block.port,
                identity_file,
            });
        }
    }
    out
}
fn parse_file_recursive(
    ssh_dir: &Path,
    home_root: &Path,
    path: &Path,
    depth: usize,
    visited: &mut HashSet<PathBuf>,
    blocks: &mut Vec<RawBlock>,
) {
    if depth > MAX_INCLUDE_DEPTH || visited.len() >= MAX_FILES_VISITED {
        return;
    }
    let Some((canonical, contents)) = read_config_file(ssh_dir, path) else {
        return;
    };
    if !visited.insert(canonical) {
        return;
    }
    let mut current = RawBlock {
        ignore: true,
        ..Default::default()
    };
    for raw_line in contents.lines() {
        let line = strip_comment(raw_line).trim();
        let Some((key, value)) = (!line.is_empty()).then(|| split_directive(line)).flatten() else {
            continue;
        };
        match key.to_ascii_lowercase().as_str() {
            "include" => {
                flush_block(&mut current, blocks, true);
                for tok in split_tokens(value) {
                    for inc in resolve_include_pattern(ssh_dir, home_root, &tok) {
                        parse_file_recursive(ssh_dir, home_root, &inc, depth + 1, visited, blocks);
                    }
                }
            }
            "host" => {
                flush_block(&mut current, blocks, false);
                current.aliases = split_tokens(value);
            }
            "match" => flush_block(&mut current, blocks, true),
            "hostname" if !current.ignore && current.hostname.is_none() => {
                current.hostname = single_token(value);
            }
            "user" if !current.ignore && current.user.is_none() => {
                current.user = single_token(value);
            }
            "port" if !current.ignore && current.port.is_none() => {
                current.port = single_token(value)
                    .and_then(|t| t.parse::<u16>().ok())
                    .filter(|p| *p > 0);
            }
            "identityfile" if !current.ignore && current.identity_file.is_none() => {
                current.identity_file = single_token(value);
            }
            _ => {}
        }
    }
    flush_block(&mut current, blocks, true);
}
pub(super) fn read_config_file(ssh_dir: &Path, path: &Path) -> Option<(PathBuf, String)> {
    let metadata = fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > MAX_CONFIG_BYTES
    {
        return None;
    }
    let canonical = fs::canonicalize(path).ok()?;
    if !canonical.starts_with(fs::canonicalize(ssh_dir).ok()?) {
        return None;
    }
    let mut contents = String::new();
    fs::File::open(&canonical)
        .ok()?
        .take(MAX_CONFIG_BYTES + 1)
        .read_to_string(&mut contents)
        .ok()?;
    (contents.len() as u64 <= MAX_CONFIG_BYTES).then_some((canonical, contents))
}
fn flush_block(current: &mut RawBlock, blocks: &mut Vec<RawBlock>, ignore_next: bool) {
    if !current.aliases.is_empty() {
        blocks.push(std::mem::take(current));
    }
    current.ignore = ignore_next;
}
pub(super) fn strip_comment(line: &str) -> &str {
    let mut quoted = false;
    for (idx, ch) in line.char_indices() {
        if ch == '"' {
            quoted = !quoted;
        } else if ch == '#' && !quoted {
            return &line[..idx];
        }
    }
    line
}
pub(super) fn split_directive(line: &str) -> Option<(&str, &str)> {
    let end = line.find(|c: char| c.is_ascii_whitespace() || c == '=')?;
    let key = &line[..end];
    let rest = line[end..].trim_start();
    let value = rest.strip_prefix('=').map(str::trim_start).unwrap_or(rest);
    (!key.is_empty() && !value.is_empty()).then_some((key, value))
}
pub(super) fn split_tokens(raw: &str) -> Vec<String> {
    let (mut out, mut cur, mut quoted) = (Vec::new(), String::new(), false);
    for ch in raw.chars() {
        if ch == '"' {
            quoted = !quoted;
        } else if ch.is_ascii_whitespace() && !quoted {
            if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
        } else {
            cur.push(ch);
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}
pub(super) fn single_token(raw: &str) -> Option<String> {
    let mut tokens = split_tokens(raw);
    (tokens.len() == 1).then(|| tokens.pop()).flatten()
}
fn is_safe_alias(alias: &str) -> bool {
    !alias.is_empty()
        && alias.len() <= 64
        && !alias.contains(['*', '?', '!'])
        && is_safe_token(alias)
}
fn is_safe_token(token: &str) -> bool {
    !token.is_empty()
        && token.len() <= 253
        && !token.starts_with('-')
        && token
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':'))
}

pub(super) fn normalize_identity_path(
    raw: &str,
    home_root: &Path,
    ssh_dir: &Path,
) -> Option<String> {
    if raw.is_empty() || raw.starts_with('-') || raw.chars().any(char::is_control) {
        return None;
    }
    let path = if let Some(rest) = raw.strip_prefix("~/").or_else(|| raw.strip_prefix("%d/")) {
        home_root.join(rest)
    } else {
        let p = PathBuf::from(raw);
        if p.is_absolute() {
            p
        } else {
            ssh_dir.join(p)
        }
    };
    (!path.components().any(|c| matches!(c, Component::ParentDir)) && path.starts_with(ssh_dir))
        .then(|| path.to_string_lossy().into_owned())
}

pub(super) fn resolve_include_pattern(
    ssh_dir: &Path,
    home_root: &Path,
    pattern: &str,
) -> Vec<PathBuf> {
    if pattern.starts_with('-') || pattern.chars().any(char::is_control) {
        return Vec::new();
    }
    let expanded = match pattern.strip_prefix("~/") {
        Some(rest) => home_root.join(rest),
        None => {
            let p = PathBuf::from(pattern);
            if p.is_absolute() {
                p
            } else {
                ssh_dir.join(p)
            }
        }
    };
    if !expanded.starts_with(ssh_dir)
        || expanded
            .components()
            .any(|part| matches!(part, Component::ParentDir))
    {
        return Vec::new();
    }
    let Some(file_name) = expanded.file_name().and_then(|n| n.to_str()) else {
        return Vec::new();
    };
    if !file_name.contains(['*', '?']) {
        return vec![expanded];
    }
    let Some(entries) = expanded.parent().and_then(|p| fs::read_dir(p).ok()) else {
        return Vec::new();
    };
    let mut matched: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| wildcard_match(file_name, n))
        })
        .collect();
    matched.sort();
    matched
}

fn wildcard_match(pattern: &str, text: &str) -> bool {
    let (p, t) = (pattern.as_bytes(), text.as_bytes());
    let (mut pi, mut ti, mut star_pi, mut star_ti) = (0usize, 0usize, None, 0usize);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == b'?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == b'*' {
            star_pi = Some(pi);
            pi += 1;
            star_ti = ti;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_ti += 1;
            ti = star_ti;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == b'*' {
        pi += 1;
    }
    pi == p.len()
}
