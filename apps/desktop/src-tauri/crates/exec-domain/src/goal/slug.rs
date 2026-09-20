use std::fmt;

use serde::{Deserialize, Serialize};

const MAX_SLUG_BYTES: usize = 200;

/// A validated Goal directory name.
///
/// This type validates an identifier that has already been chosen. It does not
/// sanitize arbitrary text because silently changing a value can hide a path
/// boundary mistake from its caller.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct GoalSlug(String);

impl GoalSlug {
    pub fn parse(value: &str) -> Result<Self, SlugError> {
        if value.is_empty() {
            return Err(SlugError::Empty);
        }
        if value.len() > MAX_SLUG_BYTES {
            return Err(SlugError::TooLong);
        }
        if !value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        {
            return Err(SlugError::InvalidCharacter);
        }
        Ok(Self(value.to_owned()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn into_inner(self) -> String {
        self.0
    }
}

impl AsRef<str> for GoalSlug {
    fn as_ref(&self) -> &str {
        self.as_str()
    }
}

/// Produce the concise durable title for a conversational Goal.
///
/// The opening delegation is the only durable statement of what the work is.
/// Collapse it to one readable line so a worker-specific display title cannot
/// become the Goal's identity.
pub fn title_from_objective(objective: &str) -> Option<String> {
    let mut title = String::new();
    let mut pending_space = false;
    for character in objective.chars() {
        if character.is_whitespace() || character.is_control() {
            pending_space = !title.is_empty();
            continue;
        }
        if pending_space {
            title.push(' ');
            pending_space = false;
        }
        if title.len() + character.len_utf8() > 200 {
            break;
        }
        title.push(character);
    }
    (!title.is_empty()).then_some(title)
}

/// Derive the readable portion of a Goal slug from its objective.
///
/// The Store appends a numeric suffix when another Goal in the same repository
/// already owns this base. Keeping the base semantic gives the `.exec` path a
/// useful human meaning without weakening its single-component boundary.
pub fn slug_base_from_objective(objective: &str) -> String {
    let mut slug = String::new();
    let mut pending_separator = false;
    for character in objective.chars() {
        if character.is_ascii_alphanumeric() {
            if pending_separator && !slug.is_empty() {
                slug.push('-');
            }
            slug.push(character.to_ascii_lowercase());
            pending_separator = false;
        } else {
            pending_separator = !slug.is_empty();
        }
        if slug.len() >= 180 {
            break;
        }
    }
    let slug = slug.trim_end_matches('-');
    if slug.is_empty() {
        "goal".to_string()
    } else {
        slug.to_string()
    }
}

impl fmt::Display for GoalSlug {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Why a candidate Goal slug is not safe to use as a directory name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SlugError {
    Empty,
    TooLong,
    InvalidCharacter,
}

impl fmt::Display for SlugError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let message = match self {
            Self::Empty => "Goal slug cannot be empty",
            Self::TooLong => "Goal slug is too long",
            Self::InvalidCharacter => "Goal slug contains an invalid character",
        };
        formatter.write_str(message)
    }
}

impl std::error::Error for SlugError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_a_single_safe_path_component() {
        let slug = GoalSlug::parse("release-2026-09").unwrap();

        assert_eq!(slug.as_str(), "release-2026-09");
    }

    #[test]
    fn rejects_path_traversal_and_sanitization_candidates() {
        for candidate in ["../../etc", "release/name", "UPPER", "has_space", ""] {
            assert!(GoalSlug::parse(candidate).is_err(), "{candidate}");
        }
    }

    #[test]
    fn rejects_a_slug_longer_than_the_storage_boundary() {
        let candidate = "a".repeat(MAX_SLUG_BYTES + 1);

        assert_eq!(GoalSlug::parse(&candidate), Err(SlugError::TooLong));
    }

    #[test]
    fn objective_identity_uses_the_objective_not_a_worker_label() {
        assert_eq!(
            title_from_objective("  Fix\n the OAuth callback   retries.  "),
            Some("Fix the OAuth callback retries.".to_string())
        );
        assert_eq!(
            slug_base_from_objective("Fix the OAuth callback retries."),
            "fix-the-oauth-callback-retries"
        );
    }
}
