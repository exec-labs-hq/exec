use super::is_refused_app;

#[test]
fn input_accepts_an_independent_ready_display_at_zero_origin() {
    use super::{input_geometry, DisplayGeometry};
    let ready = DisplayGeometry {
        is_virtual: true,
        ..DisplayGeometry::default()
    };
    assert!(input_geometry(ready).is_ok());
}

#[test]
fn input_refuses_primary_displays() {
    use super::{input_geometry, DisplayGeometry};
    assert!(input_geometry(DisplayGeometry::default()).is_err());
}

#[test]
fn input_refuses_unready_virtual_displays() {
    use super::{input_geometry, DisplayGeometry};
    assert!(input_geometry(DisplayGeometry {
        is_virtual: true,
        width: 0.0,
        height: 0.0,
        ..DisplayGeometry::default()
    })
    .is_err());
}

#[test]
fn exec_terminals_and_credential_stores_are_refused() {
    for name in [
        "Exec",
        "Terminal",
        "Terminal.APP",
        "iTerm.app",
        " Keychain Access ",
        "System Settings",
    ] {
        assert!(is_refused_app(name), "{name}");
    }
    for name in ["Calculator", "Notes", "Keynote", "Slack"] {
        assert!(!is_refused_app(name), "{name}");
    }
}
