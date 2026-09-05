//! Tracked filenames that commonly hold credentials.
//!
//! This is a path check and nothing more. No file is opened, no content is
//! read, and no entropy is measured, so it cannot find a key pasted into a
//! source file and must never be described as secret detection. What it is good
//! at is the common accident: a `.env` or a private key that was committed and
//! forgotten, about to be sent to a provider.
//!
//! It lives in native rather than in the renderer because it is a gate, not a
//! hint. Admission refuses a batch whose captured range matches until the
//! person has said to continue, and a check a caller could skip by not calling
//! it would not be a gate. The renderer previews the same answer by asking this
//! module, so there is one list rather than two that drift.

/// Matched case-insensitively against the final path segment.
///
/// `*` matches any run of characters within the segment only, so a pattern can
/// never reach across a directory boundary.
///
/// The list is versioned with the product rather than configurable. A person
/// cannot reasonably be asked to maintain it, and a wrong entry here costs one
/// extra confirmation rather than a leak.
const PATTERNS: &[&str] = &[
    ".env",
    ".env.*",
    "*.pem",
    "*.key",
    "*.p12",
    "*.pfx",
    "id_rsa*",
    "id_ed25519*",
    "credentials.json",
    "service-account*.json",
    ".npmrc",
    ".pypirc",
];

/// How many flagged paths a person is shown.
///
/// A warning listing two hundred files is one nobody reads. The count of the
/// rest is not shown either: the point is to make the person look, and a
/// truncated list already does that.
const MAX_FLAGGED: usize = 8;

/// Whether one lower-cased file name matches one pattern.
fn matches(name: &str, pattern: &str) -> bool {
    let mut cursor = 0usize;
    let parts: Vec<&str> = pattern.split('*').collect();
    if parts.len() == 1 {
        return name == pattern;
    }
    for (index, part) in parts.iter().enumerate() {
        if part.is_empty() {
            continue;
        }
        if index == 0 {
            if !name.starts_with(part) {
                return false;
            }
            cursor = part.len();
            continue;
        }
        if index == parts.len() - 1 && !pattern.ends_with('*') {
            // A trailing literal must land at the very end, and must not
            // overlap whatever an earlier segment already consumed.
            return name.len() >= cursor + part.len() && name.ends_with(part);
        }
        match name[cursor..].find(part) {
            Some(found) => cursor += found + part.len(),
            None => return false,
        }
    }
    true
}

/// The paths worth warning about, in the order they were given.
///
/// Returns paths, never contents, and never more than a person can read.
pub(crate) fn flag<'a>(paths: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    let mut flagged = Vec::new();
    for path in paths {
        let name = path.rsplit('/').next().unwrap_or(path).to_ascii_lowercase();
        if PATTERNS.iter().any(|pattern| matches(&name, pattern)) {
            flagged.push(path.to_string());
        }
        if flagged.len() >= MAX_FLAGGED {
            break;
        }
    }
    flagged
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_common_committed_credential_shapes_are_flagged() {
        let flagged = flag([
            "src/main.rs",
            ".env",
            "config/.env.production",
            "certificates/client.p12",
            "keys/id_ed25519",
            "deploy/service-account-prod.json",
            "docs/environment.md",
            "src/keyboard.rs",
        ]);
        assert_eq!(
            flagged,
            vec![
                ".env",
                "config/.env.production",
                "certificates/client.p12",
                "keys/id_ed25519",
                "deploy/service-account-prod.json",
            ]
        );
    }

    #[test]
    fn a_pattern_never_reaches_across_a_directory_boundary() {
        // The name is the last segment only, so a directory called `secrets.pem`
        // does not flag every ordinary file inside it.
        assert!(flag(["secrets.pem/readme.md"]).is_empty());
        assert_eq!(flag(["secrets.pem/server.pem"]).len(), 1);
    }

    #[test]
    fn matching_is_case_insensitive_and_anchored_at_both_ends() {
        assert_eq!(flag(["config/.ENV"]).len(), 1);
        assert_eq!(flag(["Keys/ID_RSA.pub"]).len(), 1);
        // `*.key` must not match a file that merely contains the word.
        assert!(flag(["src/key.rs", "src/keys.rsx", "monkey"]).is_empty());
    }

    #[test]
    fn the_list_a_person_is_shown_is_bounded() {
        let many: Vec<String> = (0..40).map(|index| format!("keys/id_rsa{index}")).collect();
        let flagged = flag(many.iter().map(String::as_str));
        assert_eq!(flagged.len(), MAX_FLAGGED);
    }
}
