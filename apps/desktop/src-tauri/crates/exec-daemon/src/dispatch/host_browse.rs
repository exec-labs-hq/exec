//! Owner-authenticated remote/local directory browser (`browse_host_dir`).

use std::fs;
use std::path::{Component, Path, PathBuf};

use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

const MAX_ENTRIES: usize = 500;

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "snake_case", deny_unknown_fields)]
struct BrowseHostDirArgs {
    path: Option<String>,
    include_hidden: bool,
    include_files: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct HostDirEntry {
    name: String,
    path: String,
    is_dir: bool,
    is_git_repo: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct BrowseHostDirResponse {
    path: String,
    parent_path: Option<String>,
    home_path: String,
    entries: Vec<HostDirEntry>,
    truncated: bool,
}

pub(super) fn supports(name: &str) -> bool {
    name == "browse_host_dir"
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: Value,
) -> Result<Value, ServiceError> {
    if name != "browse_host_dir" {
        return Err(unsupported(name));
    }
    if context.principal.user_id.trim().is_empty() {
        return Err(ServiceError::new(
            "not_allowed",
            "Sign in to browse host directories.",
            false,
        ));
    }
    let args: BrowseHostDirArgs = if payload.is_null() {
        BrowseHostDirArgs::default()
    } else {
        decode(payload)?
    };
    let response = browse_dir(&services.home_root, args)?;
    to_json(&response)
}

fn resolve_requested_dir(home_root: &Path, raw: Option<&str>) -> Result<PathBuf, ServiceError> {
    let invalid = |msg: &str| ServiceError::new("invalid_request", msg, false);
    let candidate = match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("~") => home_root.to_path_buf(),
        Some(path_str) => {
            if path_str.contains('\0')
                || path_str.len() > 4096
                || path_str.chars().any(char::is_control)
            {
                return Err(invalid("Directory path contains invalid characters."));
            }
            let expanded = match path_str.strip_prefix("~/") {
                Some(rel) => home_root.join(rel),
                None => PathBuf::from(path_str),
            };
            if expanded
                .components()
                .any(|c| matches!(c, Component::ParentDir))
            {
                return Err(invalid(
                    "Directory path cannot contain '..' traversal segments.",
                ));
            }
            if !expanded.is_absolute() {
                return Err(invalid(
                    "Directory path must be absolute or start with '~/'.",
                ));
            }
            expanded
        }
    };
    let canonical = candidate
        .canonicalize()
        .map_err(|_| invalid("The requested directory does not exist or cannot be read."))?;
    if !canonical.is_dir() {
        return Err(invalid("The requested path is not a directory."));
    }
    Ok(canonical)
}

fn browse_dir(
    home_root: &Path,
    args: BrowseHostDirArgs,
) -> Result<BrowseHostDirResponse, ServiceError> {
    let canonical = resolve_requested_dir(home_root, args.path.as_deref())?;
    let home_canonical = home_root
        .canonicalize()
        .unwrap_or_else(|_| home_root.to_path_buf());
    let read_dir = fs::read_dir(&canonical).map_err(|_| {
        ServiceError::new("not_allowed", "Permission denied reading directory.", false)
    })?;

    let mut raw_entries = Vec::new();
    for item in read_dir.flatten() {
        let name = item.file_name().to_string_lossy().into_owned();
        if name.is_empty() || (!args.include_hidden && name.starts_with('.')) {
            continue;
        }
        let path = item.path();
        let Ok(meta) = fs::metadata(&path) else {
            continue;
        };
        let is_dir = meta.is_dir();
        if !is_dir && !args.include_files {
            continue;
        }
        let canon_entry = path.canonicalize().unwrap_or(path);
        let is_git_repo = is_dir && canon_entry.join(".git").exists();
        raw_entries.push(HostDirEntry {
            name,
            path: canon_entry.to_string_lossy().into_owned(),
            is_dir,
            is_git_repo,
        });
    }

    raw_entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| {
                a.name
                    .to_ascii_lowercase()
                    .cmp(&b.name.to_ascii_lowercase())
            })
            .then_with(|| a.name.cmp(&b.name))
    });
    let truncated = raw_entries.len() > MAX_ENTRIES;
    raw_entries.truncate(MAX_ENTRIES);

    let parent_path = canonical
        .parent()
        .filter(|parent| *parent != canonical)
        .map(|parent| parent.to_string_lossy().into_owned());

    Ok(BrowseHostDirResponse {
        path: canonical.to_string_lossy().into_owned(),
        parent_path,
        home_path: home_canonical.to_string_lossy().into_owned(),
        entries: raw_entries,
        truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::boot::boot_test_fixture;
    use exec_domain::VerifiedPrincipal;
    use serde_json::json;

    #[test]
    fn browse_host_dir_defaults_to_home_detects_git_repos_and_rejects_traversal() {
        let root = tempfile::tempdir().unwrap();
        let daemon = boot_test_fixture(root.path()).unwrap();
        let home = &daemon.services.home_root;
        fs::create_dir_all(home.join("alpha-repo/.git")).unwrap();
        fs::create_dir_all(home.join("beta-folder")).unwrap();
        fs::create_dir_all(home.join(".hidden-dir")).unwrap();

        let ctx = RequestContext {
            principal: VerifiedPrincipal {
                user_id: "user-1".into(),
                organization_id: None,
                organization_role: None,
            },
            subscriber_id: "sub-1".into(),
            control: None,
        };

        let listed = dispatch(&daemon.services, &ctx, "browse_host_dir", json!({})).unwrap();
        let entries = listed["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0]["name"], "alpha-repo");
        assert_eq!(entries[0]["isDir"], true);
        assert_eq!(entries[0]["isGitRepo"], true);
        assert_eq!(entries[1]["name"], "beta-folder");
        assert_eq!(entries[1]["isGitRepo"], false);
        assert!(listed["homePath"].as_str().is_some());

        let traversal = dispatch(
            &daemon.services,
            &ctx,
            "browse_host_dir",
            json!({ "path": "~/../etc" }),
        )
        .unwrap_err();
        assert_eq!(traversal.code, "invalid_request");

        let nul = dispatch(
            &daemon.services,
            &ctx,
            "browse_host_dir",
            json!({ "path": "/tmp/bad\0path" }),
        )
        .unwrap_err();
        assert_eq!(nul.code, "invalid_request");
    }
}
