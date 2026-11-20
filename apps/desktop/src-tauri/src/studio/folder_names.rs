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

/// Cleans a canvas title or user-entered stem into a safe slug (`<= 48` chars, `is_slug` valid)
/// for `<title>-<YYYYMMDD-HHMM>.mp4` export filenames (`07` s3).
pub(crate) fn clean_export_stem(raw: &str) -> String {
    let trimmed = raw.trim();
    let without_ext = trimmed
        .strip_suffix(".mp4")
        .or_else(|| trimmed.strip_suffix(".MP4"))
        .unwrap_or(trimmed);
    let mut out = String::with_capacity(48);
    let mut prev_hyphen = true;
    for ch in without_ext.chars() {
        if ch.is_ascii_alphanumeric() {
            if out.len() >= 48 {
                break;
            }
            out.push(ch.to_ascii_lowercase());
            prev_hyphen = false;
        } else if !prev_hyphen && out.len() < 48 {
            out.push('-');
            prev_hyphen = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.is_empty() {
        "video".to_owned()
    } else {
        out
    }
}

/// Formats `<base>.mp4` (`suffix <= 1`) or `<base>-<suffix>.mp4` (`suffix >= 2`).
pub(crate) fn export_mp4_filename(base_stem: &str, suffix: u32) -> String {
    if suffix <= 1 {
        format!("{base_stem}.mp4")
    } else {
        format!("{base_stem}-{suffix}.mp4")
    }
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

    #[test]
    fn clean_export_stem_produces_valid_slugs_and_numeric_suffixes() {
        use super::{clean_export_stem, export_mp4_filename};
        for (raw, expected) in [
            ("  Product Launch 2026!  ", "product-launch-2026"),
            ("My_Cut.MP4", "my-cut"),
            ("../../../etc/passwd", "etc-passwd"),
            ("   ---   ", "video"),
            (&"A".repeat(80), &"a".repeat(48)),
        ] {
            let cleaned = clean_export_stem(raw);
            assert_eq!(cleaned, expected);
            assert!(is_slug(&cleaned), "must be valid slug: {cleaned}");
        }
        assert_eq!(
            export_mp4_filename("demo-20261120-1900", 1),
            "demo-20261120-1900.mp4"
        );
        assert_eq!(
            export_mp4_filename("demo-20261120-1900", 2),
            "demo-20261120-1900-2.mp4"
        );
    }
}
