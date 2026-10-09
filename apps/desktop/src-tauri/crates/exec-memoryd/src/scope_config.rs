//! Bounded Git config subset for origin URLs, with Git quoting and comments.
//! Includes are intentionally not followed; unsupported input uses path identity.

pub(super) fn origin_url(text: &str) -> Option<String> {
    let mut origin = false;
    let mut found = None;
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with(['#', ';']) {
            continue;
        }
        if line.starts_with('[') {
            let end = line.find(']')?;
            if !line[end + 1..].trim().is_empty() && !line[end + 1..].trim().starts_with(['#', ';'])
            {
                return None;
            }
            let section = line[1..end].trim();
            origin = section
                .split_once(char::is_whitespace)
                .is_some_and(|(name, sub)| {
                    name.eq_ignore_ascii_case("remote") && sub.trim() == "\"origin\""
                });
            continue;
        }
        if !origin {
            continue;
        }
        let (key, value) = line.split_once('=')?;
        if !key.trim().eq_ignore_ascii_case("url") {
            continue;
        }
        if found.is_some() {
            return None;
        }
        found = Some(config_value(value)?);
    }
    found
}

fn config_value(raw: &str) -> Option<String> {
    let mut result = String::new();
    let mut quoted = false;
    let mut escaped = false;
    for ch in raw.trim_start().chars() {
        if escaped {
            result.push(match ch {
                'n' => '\n',
                't' => '\t',
                'b' => '\u{8}',
                '\\' => '\\',
                '"' => '"',
                _ => return None,
            });
            escaped = false;
        } else {
            match ch {
                '\\' => escaped = true,
                '"' => quoted = !quoted,
                '#' | ';' if !quoted => break,
                _ => result.push(ch),
            }
        }
    }
    if quoted || escaped {
        return None;
    }
    let value = result.trim();
    if value.is_empty() || value.chars().any(|c| c.is_control()) {
        return None;
    }
    Some(value.to_owned())
}

pub(super) fn normalize_remote(raw: &str) -> Option<String> {
    if raw.len() > 4096 || raw.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }
    let (host, path) = if let Some((scheme, rest)) = raw.split_once("://") {
        if !matches!(scheme, "https" | "http" | "ssh" | "git") {
            return None;
        }
        let (authority, path) = rest.split_once('/')?;
        (authority.rsplit('@').next()?, path)
    } else {
        let (authority, path) = raw.split_once(':')?;
        (authority.rsplit('@').next()?, path)
    };
    if host.is_empty()
        || !host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':'))
    {
        return None;
    }
    let path = path
        .trim_matches('/')
        .strip_suffix(".git")
        .unwrap_or(path.trim_matches('/'));
    if path.is_empty()
        || path.contains(['?', '#', '\\'])
        || path
            .split('/')
            .any(|p| p.is_empty() || p == "." || p == "..")
    {
        return None;
    }
    Some(format!("{}/{}", host.to_ascii_lowercase(), path))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn git_config_quotes_comments_and_remote_equivalence() {
        let url = origin_url("[remote \"other\"]\n url=bad\n[remote \"origin\"]\n URL = \"ssh://git@EXAMPLE.com/team/Repo.git\" # comment\n").unwrap();
        assert_eq!(
            normalize_remote(&url),
            normalize_remote("git@example.com:team/Repo/")
        );
        assert_eq!(
            normalize_remote("https://user:password@example.com/team/Repo.git"),
            Some("example.com/team/Repo".into())
        );
        assert!(origin_url("[remote \"origin\"]\nurl = a\nurl=b\n").is_none());
        assert!(normalize_remote("file:///tmp/repo").is_none());
        assert!(normalize_remote("git@host:../repo").is_none());
    }
}
