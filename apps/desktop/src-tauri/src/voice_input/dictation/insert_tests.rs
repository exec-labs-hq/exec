use super::*;
use std::cell::Cell;

fn race(
    second: Option<((u32, u32), Focus)>,
    secure_later: bool,
    active_later: bool,
) -> (Delivery, u32) {
    let calls = Cell::new(0);
    let borrowed = Cell::new(false);
    let posts = Cell::new(0);
    let result = deliver_with(
        || {
            let n = calls.get();
            calls.set(n + 1);
            if n == 0 {
                Some(((1, 10), Focus::Editable))
            } else {
                second
            }
        },
        || {},
        |paste| {
            borrowed.set(true);
            if paste() {
                Outcome::Pasted
            } else {
                Outcome::Failed
            }
        },
        |validate| {
            if !validate() {
                return false;
            }
            posts.set(posts.get() + 1);
            true
        },
        || borrowed.get() && secure_later,
        || !borrowed.get() || active_later,
    );
    (result, posts.get())
}

#[test]
fn unknown_after_accessibility_retry_never_borrows_clipboard() {
    let attempts = Cell::new(0);
    let result = deliver_with(
        || Some((1, Focus::Unknown)),
        || attempts.set(attempts.get() + 1),
        |_| panic!("unknown target must not borrow clipboard"),
        |_| panic!("unknown target must not post"),
        || false,
        || true,
    );
    assert_eq!(attempts.get(), 1);
    assert_eq!(result, Delivery::NoTarget);
}

#[test]
fn changed_or_missing_identity_never_posts() {
    for next in [
        Some(((2, 10), Focus::Editable)),
        Some(((1, 11), Focus::Editable)),
        None,
    ] {
        let (outcome, posts) = race(next, false, true);
        assert_eq!(posts, 0);
        assert_eq!(outcome, Delivery::NoTarget);
    }
}

#[test]
fn newly_secure_focus_never_posts() {
    let (_, posts) = race(Some(((1, 10), Focus::Secure)), false, true);
    assert_eq!(posts, 0);
    let (_, posts) = race(Some(((1, 10), Focus::Editable)), true, true);
    assert_eq!(posts, 0);
}

#[test]
fn a_sensitive_paste_probe_permanently_excludes_history() {
    let mut history = Some(HistorySource::default());
    HistorySource::observe(&mut history, Focus::Editable, || Some(Some("Notes".into())));
    HistorySource::observe(&mut history, Focus::Secure, || {
        panic!("secure field needs no app metadata")
    });
    HistorySource::observe(&mut history, Focus::Editable, || {
        panic!("a later safe probe cannot re-admit history")
    });
    assert!(history.is_none());
}

#[test]
fn history_uses_the_delivery_app_and_excludes_sensitive_context() {
    let mut history = Some(HistorySource::default());
    HistorySource::observe(&mut history, Focus::Editable, || Some(Some("Notes".into())));
    HistorySource::observe(&mut history, Focus::Editable, || Some(Some("Mail".into())));
    assert_eq!(
        history
            .as_ref()
            .and_then(|source| source.app_name.as_deref()),
        Some("Mail")
    );
    HistorySource::observe(&mut history, Focus::Editable, || None);
    assert!(history.is_none());
}

#[test]
fn cancelled_during_clipboard_borrow_never_posts() {
    let (_, posts) = race(Some(((1, 10), Focus::Editable)), false, false);
    assert_eq!(posts, 0);
}

#[test]
fn a_paste_posted_to_the_verified_field_is_reported_as_pasted() {
    // Reporting it as NoTarget made a successful paste say "Copied" and overwrite the clipboard.
    let (outcome, posts) = race(Some(((1, 10), Focus::Editable)), false, true);
    assert_eq!(posts, 1);
    assert_eq!(outcome, Delivery::Inserted);
}

#[test]
fn dvorak_uses_the_logical_command_v_key() {
    assert_eq!(
        key_for_paste(|key| match key {
            9 => Some('.'),
            47 => Some('v'),
            _ => None,
        }),
        Some(47)
    );
}

#[test]
fn missing_command_v_has_no_physical_key_fallback() {
    assert_eq!(key_for_paste(|_| None), None);
}
