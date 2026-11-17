//! Deterministic fallback search paths for developer tools.

use std::env;
use std::path::PathBuf;

/// Returns the process path plus conservative platform and package-manager
/// locations. The login environment augments this with the person's actual
/// shell path when a terminal-agent action explicitly requests it.
pub fn developer_tool_paths() -> Vec<PathBuf> {
    let mut paths = env::var_os("PATH")
        .as_deref()
        .map(env::split_paths)
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();

    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    let platform_paths = [
        PathBuf::from("/usr/bin"),
        PathBuf::from("/bin"),
        PathBuf::from("/usr/sbin"),
        PathBuf::from("/sbin"),
        PathBuf::from("/usr/local/bin"),
    ];
    #[cfg(target_os = "macos")]
    let platform_paths = {
        let mut paths = vec![
            PathBuf::from("/usr/bin"),
            PathBuf::from("/bin"),
            PathBuf::from("/usr/sbin"),
            PathBuf::from("/sbin"),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/opt/homebrew/bin"),
        ];
        if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
            paths.push(home.join(".local/bin"));
            paths.push(home.join(".cargo/bin"));
            paths.push(home.join("bin"));
        }
        paths
    };
    #[cfg(target_os = "linux")]
    let platform_paths = {
        let mut paths = vec![
            PathBuf::from("/usr/bin"),
            PathBuf::from("/bin"),
            PathBuf::from("/usr/sbin"),
            PathBuf::from("/sbin"),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/home/linuxbrew/.linuxbrew/bin"),
            PathBuf::from("/snap/bin"),
        ];
        if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
            paths.push(home.join(".local/bin"));
            paths.push(home.join(".cargo/bin"));
            paths.push(home.join("bin"));
        }
        paths
    };
    #[cfg(target_os = "windows")]
    let platform_paths = [
        env::var_os("ProgramFiles")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Program Files"))
            .join("nodejs"),
        env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Users\Default\AppData\Local"))
            .join(r"Microsoft\WindowsApps"),
        env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Users\Default\AppData\Roaming"))
            .join("npm"),
    ];

    for path in platform_paths {
        if !paths.contains(&path) {
            paths.push(path);
        }
    }

    if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
        for relative in [
            ".local/bin",
            ".bun/bin",
            ".cargo/bin",
            ".grok/bin",
            ".kimi-code/bin",
            ".opencode/bin",
            ".volta/bin",
            ".asdf/shims",
            ".local/share/mise/shims",
            ".deno/bin",
            "go/bin",
        ] {
            let path = home.join(relative);
            if !paths.contains(&path) {
                paths.push(path);
            }
        }
    }
    paths
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(unix)]
    fn vendor_install_locations_are_available_without_shell_refresh() {
        const CHILD_FLAG: &str = "EXEC_TOOLCHAIN_PATH_TEST_CHILD";
        if env::var_os(CHILD_FLAG).is_none() {
            let home = tempfile::tempdir().unwrap();
            let result = std::process::Command::new(env::current_exe().unwrap())
                .args(["--exact", "common::toolchain::tests::vendor_install_locations_are_available_without_shell_refresh", "--nocapture"])
                .env(CHILD_FLAG, "1").env("HOME", home.path()).env("PATH", "/usr/bin:/bin")
                .output().unwrap();
            assert!(
                result.status.success(),
                "{}\n{}",
                String::from_utf8_lossy(&result.stdout),
                String::from_utf8_lossy(&result.stderr)
            );
            return;
        }
        let home = PathBuf::from(env::var_os("HOME").unwrap());
        let paths = developer_tool_paths();
        for relative in [".grok/bin", ".kimi-code/bin", ".opencode/bin"] {
            let expected = home.join(relative);
            assert!(paths.contains(&expected), "missing {}", expected.display());
        }
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn includes_platform_and_package_manager_locations() {
        let paths = developer_tool_paths();
        for expected in ["/usr/bin", "/bin", "/opt/homebrew/bin", "/usr/local/bin"] {
            assert!(
                paths.contains(&PathBuf::from(expected)),
                "missing {expected}"
            );
        }
    }
}
