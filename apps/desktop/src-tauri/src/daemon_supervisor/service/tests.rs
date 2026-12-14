use super::{
    ownership, plist_path, remove_plist, spec, spec::LaunchSpec, stops_on_full_quit,
    wait_for_root_release,
};
use std::path::Path;
use std::time::Instant;

#[test]
fn commercial_packaged_console_preserves_login_service_and_privacy_attribution() {
    assert!(ownership(true, false, false));
    assert!(!ownership(true, true, false));
    assert!(!ownership(true, false, true));
    assert!(!ownership(false, false, false));
    let spec = LaunchSpec::new(
        Path::new("/Applications/Exec.app/Contents/MacOS/Exec"),
        Path::new("/tmp/private data"),
        Path::new("/Users/person"),
        501,
        "build-1",
        false,
    );
    assert!(!spec.plist.contains("--exit-with-parent"));
    assert!(spec.plist.contains("<key>KeepAlive</key><true/>"));
    assert!(spec
        .plist
        .contains("<key>ProcessType</key><string>Interactive</string>"));
    assert!(!spec
        .plist
        .contains("<key>ProcessType</key><string>Background</string>"));
    assert!(spec
        .plist
        .contains("<key>ExitTimeOut</key><integer>25</integer>"));
    assert!(spec.plist.contains(
        "<key>AssociatedBundleIdentifiers</key><array><string>com.exec.app</string></array>"
    ));
    assert!(spec.plist.contains(
        "<key>ProgramArguments</key><array><string>/Applications/Exec.app/Contents/MacOS/Exec</string>"
    ));
    assert!(spec.target.starts_with("gui/501/com.exec.app.execd."));
}

#[test]
fn full_quit_only_unloads_the_packaged_oss_service() {
    assert!(stops_on_full_quit(true, true, false));
    assert!(!stops_on_full_quit(true, true, true));
    assert!(!stops_on_full_quit(true, false, false));
    assert!(!stops_on_full_quit(false, true, false));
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
        true,
    );
    let again = LaunchSpec::new(
        binary,
        Path::new("/tmp/one"),
        Path::new("/Users/person"),
        501,
        "build-1",
        true,
    );
    let other = LaunchSpec::new(
        binary,
        Path::new("/tmp/two"),
        Path::new("/Users/person"),
        501,
        "build-1",
        true,
    );
    assert_eq!(first.label, again.label);
    assert_ne!(first.label, other.label);
    assert_eq!(first.target, spec::target_for(Path::new("/tmp/one"), 501));
    assert_ne!(first.target, spec::target_for(Path::new("/tmp/one"), 502));
    assert!(first
        .plist
        .contains("<key>ExitTimeOut</key><integer>50</integer>"));
    assert!(first.plist.contains("<key>KeepAlive</key><true/>"));
    assert!(first.plist.contains(
        "<key>AssociatedBundleIdentifiers</key><array><string>com.exec.app</string></array>"
    ));
    assert!(first.plist.contains("A&amp;B.app"));
    assert!(!first.plist.contains("TOKEN"));
}

#[test]
fn a_new_executable_path_reloads_the_same_single_instance_service() {
    let executable = Path::new("/Applications/Exec.app/Contents/MacOS/execd");
    let one = LaunchSpec::new(
        executable,
        Path::new("/tmp/data"),
        Path::new("/Users/person"),
        501,
        "build-1",
        false,
    );
    let two = LaunchSpec::new(
        Path::new("/Applications/Exec.app/Contents/MacOS/Exec"),
        Path::new("/tmp/data"),
        Path::new("/Users/person"),
        501,
        "build-1",
        false,
    );
    assert_eq!(one.label, two.label);
    assert_eq!(one.target, two.target);
    assert_ne!(one.plist, two.plist);
}

#[test]
fn quit_waits_for_the_daemon_to_release_its_root() {
    let root = tempfile::tempdir().expect("temporary engine root");
    let lock = exec_daemon::lock::DataRootLock::acquire(root.path()).expect("engine owns root");
    assert!(wait_for_root_release(root.path(), Instant::now()).is_err());
    drop(lock);
    assert!(wait_for_root_release(root.path(), Instant::now()).is_ok());
}

#[test]
fn quit_removes_only_the_registration_for_its_data_root() {
    let home = tempfile::tempdir().expect("temporary home");
    let own = plist_path(home.path(), &spec::label_for(Path::new("/tmp/our-root")));
    let other = plist_path(home.path(), &spec::label_for(Path::new("/tmp/other-root")));
    std::fs::create_dir_all(own.parent().unwrap()).unwrap();
    std::fs::write(&own, "own").unwrap();
    std::fs::write(&other, "other").unwrap();
    remove_plist(&own).unwrap();
    remove_plist(&own).unwrap();
    assert!(!own.exists());
    assert_eq!(std::fs::read_to_string(other).unwrap(), "other");
}
