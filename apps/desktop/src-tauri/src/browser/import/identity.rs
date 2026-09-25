//! Who a Chrome profile belongs to: name, email, and account picture.
//!
//! Chrome records what a person sees in its profile picker in `Local State`
//! (`profile.info_cache`, keyed by folder) and keeps the Google account picture
//! as a small PNG inside the profile folder. Missing or malformed data is never
//! an error: a profile always has a name, and simply no picture.

use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::Path;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde_json::Value;

/// Chrome's account pictures are 256x256 PNGs of a few KB. Anything larger is
/// not one, and is never read into memory.
const MAX_PICTURE_BYTES: u64 = 512 * 1024;
const DEFAULT_PICTURE_FILE: &str = "Google Profile Picture.png";

/// One profile as its owner would recognize it.
pub struct ProfileIdentity {
    pub name: String,
    pub email: Option<String>,
    /// A `data:` URL, so the UI can show it without file access.
    pub picture: Option<String>,
}

/// The `Local State` entry for one folder, before the picture is read.
pub struct LocalStateEntry {
    name: String,
    email: Option<String>,
    picture_file: Option<String>,
}

/// Read every profile's display name, email, and picture file name.
pub fn read_profile_identities(root: &Path) -> HashMap<String, LocalStateEntry> {
    let mut entries = HashMap::new();
    let Some(cache) = fs::read_to_string(root.join("Local State"))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|json| json.get("profile")?.get("info_cache")?.as_object().cloned())
    else {
        return entries;
    };
    for (folder, info) in cache {
        let field = |key: &str| {
            info.get(key)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_owned)
        };
        // The account name is the most recognizable; the user-set profile name
        // is next; the folder label is the last resort.
        let name = field("gaia_name")
            .or_else(|| field("name"))
            .unwrap_or_else(|| friendly_profile_name(&folder));
        entries.insert(
            folder,
            LocalStateEntry {
                name,
                email: field("user_name"),
                picture_file: field("gaia_picture_file_name"),
            },
        );
    }
    entries
}

/// The identity of the profile in `folder` (at `dir`), with its picture.
pub fn of_folder(
    entries: &HashMap<String, LocalStateEntry>,
    folder: &str,
    dir: &Path,
) -> ProfileIdentity {
    let entry = entries.get(folder);
    let picture_file = entry
        .and_then(|entry| entry.picture_file.as_deref())
        .unwrap_or(DEFAULT_PICTURE_FILE);
    ProfileIdentity {
        name: entry
            .map(|entry| entry.name.clone())
            .unwrap_or_else(|| friendly_profile_name(folder)),
        email: entry.and_then(|entry| entry.email.clone()),
        picture: picture_data_url(&dir.join(picture_file)),
    }
}

/// Identify the profile at `dir`, a folder directly under Chrome's root.
pub fn of_profile_dir(dir: &Path) -> ProfileIdentity {
    let folder = dir.file_name().and_then(|name| name.to_str()).unwrap_or("");
    let entries = dir
        .parent()
        .map(read_profile_identities)
        .unwrap_or_default();
    of_folder(&entries, folder, dir)
}

/// The one folder signed in with `email`, or `None` if none or several are:
/// a guess between two profiles would sync the wrong person's data.
pub fn folder_for_email(entries: &HashMap<String, LocalStateEntry>, email: &str) -> Option<String> {
    let mut matches = entries.iter().filter(|(_, entry)| {
        entry
            .email
            .as_deref()
            .is_some_and(|known| known.eq_ignore_ascii_case(email))
    });
    let (folder, _) = matches.next()?;
    matches.next().is_none().then(|| folder.clone())
}

/// Fallback label when `Local State` has no entry for a folder.
pub fn friendly_profile_name(folder: &str) -> String {
    match folder {
        "Default" => "Default profile".to_owned(),
        other => other.to_owned(),
    }
}

/// Read a small PNG or JPEG as a `data:` URL, or `None` for anything else.
fn picture_data_url(path: &Path) -> Option<String> {
    let file = fs::File::open(path).ok()?;
    if file.metadata().ok()?.len() > MAX_PICTURE_BYTES {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(MAX_PICTURE_BYTES).read_to_end(&mut bytes).ok()?;
    let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg"
    } else {
        return None;
    };
    Some(format!("data:{mime};base64,{}", STANDARD.encode(&bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(tag: &str) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!("exec-identity-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("Profile 1")).unwrap();
        root
    }

    #[test]
    fn reads_name_email_and_picture() {
        let root = temp_root("full");
        fs::write(
            root.join("Local State"),
            r#"{"profile":{"info_cache":{"Profile 1":{"gaia_name":"Ada Lovelace","name":"Person 1","user_name":"ada@example.com","gaia_picture_file_name":"Google Profile Picture.png"}}}}"#,
        )
        .unwrap();
        fs::write(
            root.join("Profile 1/Google Profile Picture.png"),
            b"\x89PNG\r\n\x1a\nrest",
        )
        .unwrap();

        let identity = of_profile_dir(&root.join("Profile 1"));
        assert_eq!(identity.name, "Ada Lovelace");
        assert_eq!(identity.email.as_deref(), Some("ada@example.com"));
        assert!(identity
            .picture
            .unwrap()
            .starts_with("data:image/png;base64,iVBORw0KGg"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn an_email_names_a_folder_only_when_exactly_one_is_signed_in_with_it() {
        let entry = |email: Option<&str>| LocalStateEntry {
            name: "N".into(),
            email: email.map(str::to_owned),
            picture_file: None,
        };
        let mut entries = HashMap::new();
        entries.insert("Profile 1".to_owned(), entry(Some("Ada@Example.com")));
        entries.insert("Profile 2".to_owned(), entry(None));
        assert_eq!(
            folder_for_email(&entries, "ada@example.com").as_deref(),
            Some("Profile 1")
        );
        assert_eq!(folder_for_email(&entries, "grace@example.com"), None);

        entries.insert("Profile 3".to_owned(), entry(Some("ada@example.com")));
        assert_eq!(folder_for_email(&entries, "ada@example.com"), None);
    }

    #[test]
    fn falls_back_without_local_state_or_a_real_picture() {
        let root = temp_root("bare");
        fs::write(
            root.join("Profile 1/Google Profile Picture.png"),
            b"<html>not an image",
        )
        .unwrap();

        let identity = of_profile_dir(&root.join("Profile 1"));
        assert_eq!(identity.name, "Profile 1");
        assert_eq!(identity.email, None);
        assert_eq!(identity.picture, None);
        let _ = fs::remove_dir_all(&root);
    }
}
