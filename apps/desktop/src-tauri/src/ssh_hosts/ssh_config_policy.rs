//! Copy only route and identity directives into a private per-connection config.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;

use super::catalog_validation::write_private_atomic;
use super::endpoint::{validate_hostname, validate_username};
use super::ssh_config::{
    normalize_identity_path, read_config_file, resolve_include_pattern, single_token,
    split_directive, split_tokens, strip_comment, MAX_FILES_VISITED, MAX_INCLUDE_DEPTH,
};

pub(super) const UNSUPPORTED_PROXY: &str = "exec-unsupported-proxy.invalid";

pub(super) fn snapshot_config(home: &Path, private_dir: &Path) -> Result<PathBuf, ServiceError> {
    let ssh_dir = home.join(".ssh");
    let mut snapshot = ConfigSnapshot {
        home,
        ssh_dir: &ssh_dir,
        private_dir,
        files: HashMap::new(),
    };
    let root = snapshot
        .copy_config(&ssh_dir.join("config"), 0)?
        .ok_or_else(invalid_config)?;
    let user_known_hosts = quote_path(&ssh_dir.join("known_hosts"))?;
    let config = private_dir.join("config");
    let mut safe = format!(
        "Host *\n         BatchMode yes\n         StrictHostKeyChecking yes\n         GlobalKnownHostsFile /dev/null\n         UserKnownHostsFile {user_known_hosts}\n         UpdateHostKeys no\n         CheckHostIP no\n         ForwardAgent no\n         PermitLocalCommand no\n         ClearAllForwardings yes\n         ConnectTimeout 10\n         ServerAliveInterval 15\n         ServerAliveCountMax 2\n"
    );
    safe.push_str(&format!("Include {}\n", quote_path(&root)?));
    write_private_atomic(&config, safe.as_bytes())?;
    Ok(config)
}

struct ConfigSnapshot<'a> {
    home: &'a Path,
    ssh_dir: &'a Path,
    private_dir: &'a Path,
    files: HashMap<PathBuf, Option<PathBuf>>,
}

impl ConfigSnapshot<'_> {
    fn copy_config(
        &mut self,
        source: &Path,
        depth: usize,
    ) -> Result<Option<PathBuf>, ServiceError> {
        if depth > MAX_INCLUDE_DEPTH || self.files.len() >= MAX_FILES_VISITED {
            return Ok(None);
        }
        let Some((canonical, contents)) = read_config_file(self.ssh_dir, source) else {
            return Ok(None);
        };
        if let Some(file) = self.files.get(&canonical) {
            return Ok(file.clone());
        }
        let destination = self
            .private_dir
            .join(format!("include-{}", self.files.len()));
        self.files.insert(canonical.clone(), None);
        let mut safe = String::new();
        let mut ignored_match = false;
        for line in contents.lines() {
            let Some((directive, value)) = split_directive(strip_comment(line).trim()) else {
                continue;
            };
            match directive.to_ascii_lowercase().as_str() {
                "host" => {
                    ignored_match = false;
                    let patterns = split_tokens(value);
                    if patterns.is_empty() || !patterns.iter().all(|p| safe_host_pattern(p)) {
                        safe.push_str("Host !*\n");
                    } else {
                        safe.push_str(&format!("Host {}\n", patterns.join(" ")));
                    }
                }
                "match" => ignored_match = true,
                _ if ignored_match => {}
                "include" => {
                    for token in split_tokens(value) {
                        for nested in resolve_include_pattern(self.ssh_dir, self.home, &token) {
                            if let Some(file) = self.copy_config(&nested, depth + 1)? {
                                safe.push_str(&format!("Include {}\n", quote_path(&file)?));
                            }
                        }
                    }
                }
                key => {
                    if let Some(option) = allowed_value(key, value, self.home, self.ssh_dir) {
                        safe.push_str(&format!("{key} {option}\n"));
                    } else if key == "proxycommand" {
                        let jump = if value.eq_ignore_ascii_case("none") {
                            "none"
                        } else {
                            UNSUPPORTED_PROXY
                        };
                        safe.push_str(&format!("ProxyJump {jump}\n"));
                    } else if matches!(key, "proxyjump" | "hostname" | "user" | "port") {
                        safe.push_str(&format!("ProxyJump {UNSUPPORTED_PROXY}\n"));
                    }
                }
            }
        }
        write_private_atomic(&destination, safe.as_bytes())?;
        self.files.insert(canonical, Some(destination.clone()));
        Ok(Some(destination))
    }
}

fn allowed_value(key: &str, value: &str, home: &Path, ssh_dir: &Path) -> Option<String> {
    let token = single_token(value)?;
    match key {
        "hostname" if validate_hostname(&token).is_ok() => Some(token),
        "user" if validate_username(&token).is_ok() => Some(token),
        "port" if token.parse::<u16>().is_ok_and(|num| num > 0) => Some(token),
        "identitiesonly" if matches!(token.to_ascii_lowercase().as_str(), "yes" | "no") => {
            Some(token)
        }
        "identityfile" if token.eq_ignore_ascii_case("none") => Some(token),
        "identityfile" => {
            let path = normalize_identity_path(&token, home, ssh_dir)?;
            quote_path(Path::new(&path)).ok()
        }
        "proxyjump" if valid_jump_list(&token) => Some(token),
        _ => None,
    }
}

fn safe_host_pattern(value: &str) -> bool {
    let value = value.strip_prefix('!').unwrap_or(value);
    !value.is_empty()
        && value.len() <= 253
        && !value.starts_with('-')
        && value.bytes().all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'_' | b':' | b'*' | b'?')
        })
}

fn valid_jump_list(value: &str) -> bool {
    value.len() <= 512
        && value.split(',').count() <= 4
        && value.split(',').all(|jump| {
            let jump = jump.strip_prefix("ssh://").unwrap_or(jump);
            !jump.is_empty()
                && !jump.starts_with('-')
                && jump.bytes().all(|c| {
                    c.is_ascii_alphanumeric()
                        || matches!(c, b'.' | b'-' | b'_' | b'@' | b':' | b'[' | b']')
                })
        })
}

pub(super) fn quote_path(path: &Path) -> Result<String, ServiceError> {
    let path = path.to_str().ok_or_else(invalid_config)?;
    if path
        .chars()
        .any(|c| c.is_control() || matches!(c, '"' | '\\'))
    {
        return Err(invalid_config());
    }
    Ok(format!("\"{}\"", path.replace('%', "%%")))
}

pub(super) fn invalid_config() -> ServiceError {
    ServiceError::new(
        "invalid_ssh_config",
        "Exec could not read a supported SSH configuration for this host.",
        false,
    )
}
