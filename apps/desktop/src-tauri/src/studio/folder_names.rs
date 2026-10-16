//! The folder-name rules Canvas and Artifacts share. Each caller words its own error, so only the
//! yes/no rule lives here; changing it changes both kinds of project folder together.

/// A folder name: 1 to 64 lowercase letters, digits or hyphens, with no hyphen at either end.
pub(crate) fn is_slug(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && !value.starts_with('-')
        && !value.ends_with('-')
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

/// A title trimmed of surrounding space, or `None` when it is empty or over 256 characters.
pub(crate) fn trimmed_title(value: &str) -> Option<&str> {
    let value = value.trim();
    (!value.is_empty() && value.chars().count() <= 256).then_some(value)
}

#[cfg(test)]
mod tests {
    use super::{is_slug, trimmed_title};

    #[test]
    fn slugs_are_lowercase_alphanumeric_with_inner_hyphens_up_to_64() {
        for good in ["a", "landing-page", "v2", &"a".repeat(64)] {
            assert!(is_slug(good), "{good}");
        }
        for bad in [
            "",
            "-a",
            "a-",
            "A",
            "a_b",
            "a b",
            "../x",
            "é",
            &"a".repeat(65),
        ] {
            assert!(!is_slug(bad), "{bad}");
        }
    }

    #[test]
    fn titles_are_trimmed_and_bounded_in_characters() {
        assert_eq!(trimmed_title("  Hello  "), Some("Hello"));
        assert_eq!(trimmed_title("   "), None);
        assert_eq!(trimmed_title(&"é".repeat(256)).map(str::len), Some(512));
        assert_eq!(trimmed_title(&"é".repeat(257)), None);
    }
}
