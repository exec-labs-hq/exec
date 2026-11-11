//! Pure isolated-QA window policy: which labels may be controlled and how a
//! new native window must be built. No native calls, so it is unit tested.

/// Exact app windows and native Canvas popouts; arbitrary panes and screen overlays are refused.
pub(super) fn label_allowed(label: &str) -> bool {
    matches!(label, "console" | "auth" | "teach-stage" | "companion")
        || crate::studio::popout::popout_tab_id(label).is_some()
}

/// Labels a status or capture request may inspect, in lookup order.
pub(super) fn candidate_labels(requested: Option<&str>) -> Result<Vec<String>, String> {
    match requested {
        None => Ok(vec!["auth".into(), "console".into()]),
        Some(label) if label_allowed(label) => Ok(vec![label.to_owned()]),
        Some(_) => Err("QA window label invalid".into()),
    }
}

/// How a new window is built. Isolated windows start hidden and nonfocusable,
/// are placed on the owned virtual display, and only then shown.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct NewWindowPlan {
    pub visible: bool,
    pub focusable: bool,
    pub center: bool,
    pub place_on_virtual_display: bool,
}

pub(crate) fn new_window_plan(isolated: bool) -> NewWindowPlan {
    NewWindowPlan {
        visible: !isolated,
        focusable: !isolated,
        center: !isolated,
        place_on_virtual_display: isolated,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_exact_app_windows_and_canvas_popouts_are_controllable() {
        assert!(label_allowed("console") && label_allowed("auth"));
        assert!(label_allowed("canvas-popout-tab_1"));
        for bad in [
            "",
            "main",
            "canvas-popout-",
            "canvas-popout-a b",
            "browser-popout-1",
        ] {
            assert!(!label_allowed(bad), "{bad}");
            assert!(candidate_labels(Some(bad)).is_err());
        }
        assert_eq!(candidate_labels(None).unwrap(), ["auth", "console"]);
        assert_eq!(
            candidate_labels(Some("canvas-popout-x")).unwrap(),
            ["canvas-popout-x"]
        );
    }

    #[test]
    fn isolated_windows_are_hidden_nonfocusable_and_placed() {
        let plan = new_window_plan(true);
        assert!(!plan.visible && !plan.focusable && !plan.center);
        assert!(plan.place_on_virtual_display);
        let normal = new_window_plan(false);
        assert!(normal.visible && normal.focusable && normal.center);
        assert!(!normal.place_on_virtual_display);
    }

    #[test]
    fn teaching_stage_is_controllable_but_screen_overlays_are_not() {
        assert!(label_allowed("companion"));
        assert_eq!(candidate_labels(Some("companion")).unwrap(), ["companion"]);
        assert!(label_allowed("teach-stage"));
        assert_eq!(
            candidate_labels(Some("teach-stage")).unwrap(),
            ["teach-stage"]
        );
        for label in [
            "teach-overlay-1",
            "teach-stage-child",
            "teach-",
            "companion-child",
        ] {
            assert!(!label_allowed(label));
        }
    }
}
