use super::{ownership, spec::LaunchSpec};
use std::path::Path;

#[test]
fn packaged_console_quit_leaves_the_login_service_owned_by_launchd() {
    assert!(ownership(true, false, false));
    assert!(!ownership(true, true, false));
    assert!(!ownership(true, false, true));
    assert!(!ownership(false, false, false));
    let spec = LaunchSpec::new(
        Path::new("/Applications/Exec.app/Contents/MacOS/execd"),
        Path::new("/tmp/private data"),
        Path::new("/Users/person"),
        501,
        "build-1",
    );
    assert!(!spec.plist.contains("--exit-with-parent"));
    assert!(spec.plist.contains("<key>KeepAlive</key><true/>"));
    assert!(spec.target.starts_with("gui/501/com.exec.app.execd."));
}
#[test]
fn roots_are_discrete_xml_arguments_and_service_identity_is_root_scoped() {
    let binary = Path::new("/Applications/A&B.app/Contents/MacOS/execd");
    let first = LaunchSpec::new(
        binary,
        Path::new("/tmp/one"),
        Path::new("/Users/person"),
        501,
        "build-1",
    );
    let again = LaunchSpec::new(
        binary,
        Path::new("/tmp/one"),
        Path::new("/Users/person"),
        501,
        "build-1",
    );
    let other = LaunchSpec::new(
        binary,
        Path::new("/tmp/two"),
        Path::new("/Users/person"),
        501,
        "build-1",
    );
    assert_eq!(first.label, again.label);
    assert_ne!(first.label, other.label);
    assert!(first.plist.contains("A&amp;B.app"));
    assert!(!first.plist.contains("TOKEN"));
}

#[test]
fn a_new_build_reloads_the_same_single_instance_service() {
    let executable = Path::new("/Applications/Exec.app/Contents/MacOS/execd");
    let one = LaunchSpec::new(
        executable,
        Path::new("/tmp/data"),
        Path::new("/Users/person"),
        501,
        "build-1",
    );
    let two = LaunchSpec::new(
        executable,
        Path::new("/tmp/data"),
        Path::new("/Users/person"),
        501,
        "build-2",
    );
    assert_eq!(one.label, two.label);
    assert_ne!(one.plist, two.plist);
}
