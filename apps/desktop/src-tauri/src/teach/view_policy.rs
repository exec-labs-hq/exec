//! Snapshot access belongs to the primary teaching surfaces, never embedded pages.
pub(super) fn allows(view: &str, window: &str) -> bool {
    view == window
        && (matches!(view, "console" | "teach-stage")
            || view
                .strip_prefix("teach-overlay-")
                .is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit())))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_primary_console_stage_and_numeric_display_overlays_can_read_lessons() {
        for label in ["console", "teach-stage", "teach-overlay-7"] {
            assert!(allows(label, label));
        }
        for (view, window) in [
            ("browser-page", "console"),
            ("console", "browser-host"),
            ("teach-stage", "console"),
            ("settings", "settings"),
            ("teach-overlay-", "teach-overlay-"),
            ("teach-overlay-page", "teach-overlay-page"),
        ] {
            assert!(
                !allows(view, window),
                "{view} in {window} must not read a lesson"
            );
        }
    }
}
