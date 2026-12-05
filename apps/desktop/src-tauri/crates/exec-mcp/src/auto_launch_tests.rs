use super::*;
use crate::external::{ExternalArgs, ExternalMode, OsStore};

fn external(toolsets: &[&str]) -> RelayMode {
    RelayMode::External(ExternalMode::new(
        ExternalArgs {
            connection_id: "conn".into(),
            workspace_path: "/work".into(),
            toolsets: toolsets.iter().map(|s| (*s).to_owned()).collect(),
            read_only: false,
        },
        std::sync::Arc::new(OsStore),
    ))
}

#[cfg(target_os = "macos")]
mod bundle {
    use super::*;
    use crate::auto_launch::macos::app_bundle;
    use crate::endpoint::installed_socket_path;
    use std::fs;
    use std::os::unix::fs::symlink;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct Directory(PathBuf);
    impl Directory {
        fn new() -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let root = std::env::temp_dir().join(format!(
                "exec-launch-bundle-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed),
            ));
            fs::create_dir(&root).unwrap();
            Self(root)
        }

        fn app_binary(&self, app: &str, binary: &str) -> PathBuf {
            let path = self.0.join(app).join("Contents/MacOS").join(binary);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, []).unwrap();
            path
        }
    }

    impl Drop for Directory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn launch_regression_requires_expected_bundle_and_executable_names() {
        let fixture = Directory::new();
        let installed = fixture.app_binary("Exec.app", "exec-mcp");
        let bundle = installed
            .canonicalize()
            .unwrap()
            .ancestors()
            .nth(3)
            .unwrap()
            .to_owned();
        assert_eq!(app_bundle(&installed), Some(bundle.clone()));
        assert_eq!(
            app_bundle(&fixture.app_binary("Other.app", "exec-mcp")),
            None
        );
        assert_eq!(app_bundle(&fixture.app_binary("Exec.app", "execd")), None);

        let alias = fixture.0.join("exec-mcp");
        symlink(&installed, &alias).unwrap();
        assert_eq!(app_bundle(&alias), Some(bundle));
        fs::remove_file(&installed).unwrap();
        let copied = fixture.app_binary("Copy.app", "exec-mcp");
        symlink(&copied, &installed).unwrap();
        assert_eq!(app_bundle(&installed), None);
    }

    #[test]
    fn only_external_canvas_or_video_connections_may_start_the_app() {
        let fixture = Directory::new();
        let executable = fixture.app_binary("Exec.app", "exec-mcp");
        let socket = installed_socket_path().unwrap();
        let exe = Some(executable.as_path());
        let installed = Some(socket.as_path());
        assert!(AutoLaunch::for_mode(&external(&["canvas"]), installed, exe).is_some());
        assert!(AutoLaunch::for_mode(&external(&["memory", "video"]), installed, exe).is_some());
        assert!(AutoLaunch::for_mode(&external(&["memory", "browser"]), installed, exe).is_none());
        assert!(AutoLaunch::for_mode(&external(&["canvas"]), None, exe).is_none());
        assert!(AutoLaunch::for_mode(&external(&["canvas"]), installed, None).is_none());
        assert!(AutoLaunch::for_mode(
            &external(&["canvas"]),
            Some(Path::new("/tmp/mcp.sock")),
            exe
        )
        .is_none());
        assert!(AutoLaunch::for_mode(&RelayMode::Ordinary, installed, exe).is_none());
        assert!(AutoLaunch::for_mode(
            &RelayMode::CanvasOnly {
                token: "token".to_owned()
            },
            installed,
            exe
        )
        .is_none());
    }
}

#[cfg(not(target_os = "macos"))]
#[test]
fn the_packaged_app_is_never_launched_off_macos() {
    let socket = Some(Path::new("/home/user/.local/share/com.exec.app/mcp.sock"));
    let executable = Some(Path::new("/Applications/Exec.app/Contents/MacOS/exec-mcp"));
    assert!(AutoLaunch::for_mode(&external(&["canvas"]), socket, executable).is_none());
}

#[test]
fn canvas_and_video_tools_are_the_ones_the_app_serves() {
    assert!(AutoLaunch::serves("canvas_render_jsx"));
    assert!(AutoLaunch::serves("video_open"));
    assert!(!AutoLaunch::serves("browser_open"));
    assert!(!AutoLaunch::serves("canvasx"));
}

#[test]
fn launch_regression_start_and_wait_cooldowns_prevent_additional_launches() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    struct Count(Arc<AtomicUsize>);
    impl AppLauncher for Count {
        fn authorize_cold_start(&mut self, _: &RelayMode, _: Instant) -> bool {
            true
        }
        fn launch(&mut self, _: Instant) -> bool {
            self.0.fetch_add(1, Ordering::SeqCst);
            true
        }
    }
    let count = Arc::new(AtomicUsize::new(0));
    let mut auto = AutoLaunch::new(Box::new(Count(count.clone())));
    let deadline = Instant::now() + Duration::from_secs(10);
    assert!(auto.launch_due());
    assert!(auto.launch(deadline));
    assert!(!auto.launch_due());
    auto.last_launch = None;
    auto.gave_up();
    assert!(auto.backing_off());
    assert!(!auto.launch_due());
    assert_eq!(count.load(Ordering::SeqCst), 1);
}
