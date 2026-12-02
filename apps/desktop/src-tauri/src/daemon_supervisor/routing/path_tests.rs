use super::{bundled_daemon_path, bundled_exec_mcp_path};
use std::path::Path;

#[test]
fn the_packaged_daemon_never_resolves_to_the_app_executable() {
    assert_eq!(
        bundled_daemon_path(Path::new("/Applications/Exec.app/Contents/MacOS/Exec")),
        Path::new("/Applications/Exec.app/Contents/MacOS/execd")
    );
}

#[cfg(target_os = "macos")]
#[test]
fn the_packaged_app_prefers_the_branded_daemon_executable() {
    use std::os::unix::fs::PermissionsExt;

    let root = tempfile::tempdir().unwrap();
    let macos = root.path().join("Exec.app/Contents/MacOS");
    std::fs::create_dir_all(&macos).unwrap();
    let app = macos.join("app-native");
    let branded = macos.join("Exec");
    let legacy = macos.join("execd");
    for binary in [&branded, &legacy] {
        std::fs::write(binary, b"fixture").unwrap();
        std::fs::set_permissions(binary, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    assert_eq!(bundled_daemon_path(&app), branded);

    std::fs::remove_file(&branded).unwrap();
    std::os::unix::fs::symlink(&legacy, &branded).unwrap();
    assert_eq!(bundled_daemon_path(&app), legacy);
}

#[test]
fn the_mcp_stub_is_a_sibling_of_the_branded_daemon() {
    assert_eq!(
        bundled_exec_mcp_path(Path::new("/Applications/Exec.app/Contents/MacOS/Exec")),
        Path::new("/Applications/Exec.app/Contents/MacOS/exec-mcp")
    );
}
