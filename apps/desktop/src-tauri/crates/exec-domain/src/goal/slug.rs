use std::fmt;

use serde::{Deserialize, Serialize};

const MAX_SLUG_BYTES: usize = 200;

/// The `goals.title` column boundary, counted the way SQLite counts it.
///
/// `CHECK(length(title) BETWEEN 1 AND 200)` measures characters, so this
/// derivation must measure characters too. Measuring bytes instead is safe
/// only by accident, and hides the real boundary from the reader.
const MAX_TITLE_CHARS: usize = 200;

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
///
/// The separating space is charged to the budget *before* it is written. A
/// space written first and measured afterwards produced a 201-character title
/// that the column rejected, which surfaced to the delegating agent as a raw
/// constraint failure on an otherwise valid task.
pub fn title_from_objective(objective: &str) -> Option<String> {
    let mut title = String::new();
    let mut characters = 0usize;
    let mut pending_space = false;
    for character in objective.chars() {
        if character.is_whitespace() || character.is_control() {
            pending_space = !title.is_empty();
            continue;
        }
        if characters + usize::from(pending_space) + 1 > MAX_TITLE_CHARS {
            break;
        }
        if pending_space {
            title.push(' ');
            characters += 1;
            pending_space = false;
        }
        title.push(character);
        characters += 1;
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

    #[test]
    fn objective_title_stays_inside_the_column_boundary() {
        // A real delegation that used to produce 201 characters: the budget
        // filled on a word boundary, and the separating space was written
        // before it was measured.
        let objective = "Read-only repository investigation. Explain what this repository is for: inspect README, package manifests, top-level structure, main application entry points, and active product documentation. Do not edit files or run mutating commands. Return a concise evidence-backed summary with relevant paths.";

        let title = title_from_objective(objective).unwrap();

        assert_eq!(title.chars().count(), MAX_TITLE_CHARS);
        assert!(!title.ends_with(' '));
    }

    #[test]
    fn objective_title_boundary_holds_for_every_word_alignment() {
        // Sweeping the word boundary across the limit is what catches an
        // off-by-one that only one input length can reveal.
        for leading in 0..24 {
            let objective = format!("{} {}", "a".repeat(190 + leading), "b".repeat(64));

            let title = title_from_objective(&objective).unwrap();

            assert!(
                title.chars().count() <= MAX_TITLE_CHARS,
                "leading {leading} produced {}",
                title.chars().count()
            );
            assert!(
                !title.ends_with(' '),
                "leading {leading} ended with a space"
            );
        }
    }

    #[test]
    fn objective_title_keeps_whole_multi_byte_characters() {
        let objective = "é".repeat(400);

        let title = title_from_objective(&objective).unwrap();

        assert_eq!(title.chars().count(), MAX_TITLE_CHARS);
    }
}
