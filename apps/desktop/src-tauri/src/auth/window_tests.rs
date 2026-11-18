use super::{
    build_if_missing, console_may_reveal, defer_at_boot, may_retire_for_epoch,
    may_reveal_signed_out_for_epoch, retirement, service_may_retire, service_may_reveal_signed_out,
    Retirement,
};
use crate::auth::client_file::has_record;
use crate::auth::{ActiveOrganization, AuthService, PublicUser};
use std::cell::Cell;

#[test]
fn boot_defers_only_when_lazy_and_a_returning_session_is_likely() {
    assert!(defer_at_boot(true, true));
    assert!(
        !defer_at_boot(true, false),
        "a cold signed-out launch still builds auth"
    );
    assert!(
        !defer_at_boot(false, true),
        "the disabled mode keeps the previous lifecycle"
    );
    assert!(!defer_at_boot(false, false));
}

#[test]
fn console_reveal_needs_lazy_mode_and_no_native_session() {
    assert!(console_may_reveal(true, false));
    assert!(
        !console_may_reveal(true, true),
        "a stale signed-out view cannot undo a sign-in"
    );
    assert!(
        !console_may_reveal(false, false),
        "the auth page reveals itself in the previous lifecycle"
    );
}

#[test]
fn auth_is_destroyed_only_after_the_console_is_visible_in_lazy_mode() {
    assert_eq!(retirement(true, true), Retirement::Destroy);
    assert_eq!(retirement(true, false), Retirement::Hide);
    assert_eq!(retirement(false, true), Retirement::Hide);
    assert_eq!(retirement(false, false), Retirement::Hide);
}

struct Scratch(std::path::PathBuf);

impl Scratch {
    fn new(name: &str) -> Self {
        let path =
            std::env::temp_dir().join(format!("exec-auth-window-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn the_returning_hint_sees_a_record_without_reading_it() {
    let root = Scratch::new("hint");
    assert!(!has_record(&root.0));
    let instance = root.0.join("0123abcd");
    std::fs::create_dir(&instance).unwrap();
    assert!(
        !has_record(&root.0),
        "an empty instance directory is not a record"
    );
    std::fs::write(instance.join("clerk-client.json"), b"not even json").unwrap();
    assert!(has_record(&root.0), "presence is the whole hint");
}

#[cfg(unix)]
#[test]
fn a_symbolic_link_is_never_a_returning_hint() {
    let root = Scratch::new("link");
    let instance = root.0.join("0123abcd");
    std::fs::create_dir(&instance).unwrap();
    let target = root.0.join("elsewhere");
    std::fs::write(&target, b"x").unwrap();
    std::os::unix::fs::symlink(&target, instance.join("clerk-client.json")).unwrap();
    assert!(!has_record(&root.0));
}

#[test]
fn an_existing_window_is_never_rebuilt() {
    let built = Cell::new(false);
    let result = build_if_missing(
        || true,
        || {
            built.set(true);
            Ok::<(), String>(())
        },
    );
    assert_eq!(result, Ok(()));
    assert!(!built.get());
}

#[test]
fn a_lost_build_race_is_success_and_a_real_failure_is_reported() {
    let created = Cell::new(false);
    let lost_race = build_if_missing(
        || created.get(),
        || {
            created.set(true); // the other caller's window appears while ours fails
            Err("label already exists".to_string())
        },
    );
    assert_eq!(lost_race, Ok(()));
    let failure = build_if_missing(|| false, || Err("no display".to_string()));
    assert_eq!(failure, Err("no display".to_string()));
}

fn sample_user(id: &str) -> PublicUser {
    PublicUser {
        id: id.into(),
        email: "person@example.com".into(),
        email_verified: true,
        display_name: "Person".into(),
        given_name: "Person".into(),
        family_name: "Test".into(),
        avatar_url: String::new(),
    }
}

#[test]
fn epoch_gates_reject_mismatched_epochs_and_flipped_session_states() {
    assert!(may_retire_for_epoch(2, 2, true));
    assert!(!may_retire_for_epoch(3, 2, true), "epoch advanced");
    assert!(
        !may_retire_for_epoch(2, 2, false),
        "never retire while signed out"
    );

    assert!(may_reveal_signed_out_for_epoch(3, 3, false));
    assert!(
        !may_reveal_signed_out_for_epoch(4, 3, false),
        "epoch advanced"
    );
    assert!(
        !may_reveal_signed_out_for_epoch(3, 3, true),
        "never reveal signed-out window on a signed-in session"
    );
}

#[test]
fn stale_signin_retire_after_concurrent_signout_is_rejected_and_preserves_signed_out_reveal() {
    let service = AuthService::new();
    let expires_at = chrono::Utc::now().timestamp() + 3600;
    service
        .synchronize(
            "header.eyJvcmdfaWQiOiJvcmdfMSIsIm9yZ19yb2xlIjoib3JnOmFkbWluIn0.sig".into(),
            expires_at,
            sample_user("user_1"),
            ActiveOrganization {
                id: Some("org_1".into()),
                role: Some("org:admin".into()),
            },
        )
        .unwrap();
    let signin_epoch = service.transition_epoch();
    assert!(service_may_retire(&service, signin_epoch));

    // Sign-out wins before the post-lock retire closure acquires LIFETIME.
    service.clear().unwrap();
    let signout_epoch = service.transition_epoch();
    assert_ne!(signin_epoch, signout_epoch);
    assert!(!service_may_retire(&service, signin_epoch));
    assert!(service_may_reveal_signed_out(&service, signout_epoch));

    // Even if another sign-in happens later, the old sign-in epoch stays stale.
    service
        .synchronize(
            "header.eyJvcmdfaWQiOiJvcmdfMSIsIm9yZ19yb2xlIjoib3JnOmFkbWluIn0.sig".into(),
            expires_at,
            sample_user("user_1"),
            ActiveOrganization {
                id: Some("org_1".into()),
                role: Some("org:admin".into()),
            },
        )
        .unwrap();
    let next_signin_epoch = service.transition_epoch();
    assert!(!service_may_retire(&service, signin_epoch));
    assert!(!service_may_reveal_signed_out(&service, signout_epoch));
    assert!(service_may_retire(&service, next_signin_epoch));
}

#[test]
fn stale_signout_reveal_after_concurrent_signin_is_rejected() {
    let service = AuthService::new();
    let initial_signout_epoch = service.transition_epoch();
    assert!(service_may_reveal_signed_out(
        &service,
        initial_signout_epoch
    ));

    let expires_at = chrono::Utc::now().timestamp() + 3600;
    service
        .synchronize(
            "header.eyJvcmdfaWQiOiJvcmdfMSIsIm9yZ19yb2xlIjoib3JnOmFkbWluIn0.sig".into(),
            expires_at,
            sample_user("user_2"),
            ActiveOrganization {
                id: Some("org_1".into()),
                role: Some("org:admin".into()),
            },
        )
        .unwrap();
    assert!(!service_may_reveal_signed_out(
        &service,
        initial_signout_epoch
    ));

    // A later sign-out gets a fresh epoch; the earlier sign-out epoch remains superseded.
    service.clear().unwrap();
    let newer_signout_epoch = service.transition_epoch();
    assert!(!service_may_reveal_signed_out(
        &service,
        initial_signout_epoch
    ));
    assert!(service_may_reveal_signed_out(&service, newer_signout_epoch));
}
