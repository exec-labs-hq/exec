use super::*;

/// GUI applications do not reliably inherit the interactive shell's PATH.
/// Add only well-known system and package-manager locations for the current
/// platform, then execute the resolved binary directly rather than a shell.
///
/// This is the *static* safety net. `login_env` prefers the person's real login
/// `PATH` and appends this list behind it, so a machine using a version manager
/// resolves correctly even when its shim directory is not enumerated here.
/// Keep this list to locations that are conventional and stable; guessing at
/// per-user layouts belongs in the login snapshot, not in a compiled constant.
pub(crate) fn developer_tool_paths() -> Vec<PathBuf> {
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
        let mut p = vec![
            PathBuf::from("/usr/bin"),
            PathBuf::from("/bin"),
            PathBuf::from("/usr/sbin"),
            PathBuf::from("/sbin"),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/opt/homebrew/bin"),
        ];
        if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
            p.push(home.join(".local/bin"));
            p.push(home.join(".cargo/bin"));
            p.push(home.join("bin"));
        }
        p
    };
    #[cfg(target_os = "linux")]
    let platform_paths = {
        let mut p = vec![
            PathBuf::from("/usr/bin"),
            PathBuf::from("/bin"),
            PathBuf::from("/usr/sbin"),
            PathBuf::from("/sbin"),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/home/linuxbrew/.linuxbrew/bin"),
            PathBuf::from("/snap/bin"),
        ];
        if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
            p.push(home.join(".local/bin"));
            p.push(home.join(".cargo/bin"));
            p.push(home.join("bin"));
        }
        p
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

    // Per-user tool directories. Every coding CLI Exec can launch as a Terminal
    // agent is distributed through one of these, and none of them is ever on a
    // GUI process's inherited PATH.
    //
    // Version-manager *shim* directories are included; their versioned install
    // roots are not, because picking a version out of one is the manager's job
    // and a wrong guess is worse than a miss.
    if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
        for relative in [
            ".local/bin",              // pipx, pip --user, uv
            ".bun/bin",                // bun
            ".cargo/bin",              // rustup
            ".volta/bin",              // volta shims
            ".asdf/shims",             // asdf shims
            ".local/share/mise/shims", // mise shims
            ".deno/bin",               // deno
            "go/bin",                  // go install
        ] {
            let path = home.join(relative);
            if !paths.contains(&path) {
                paths.push(path);
            }
        }
    }
    paths
}

pub(super) fn developer_tool_names(name: &str) -> Vec<OsString> {
    #[cfg(target_os = "windows")]
    {
        vec![
            format!("{name}.exe").into(),
            format!("{name}.cmd").into(),
            format!("{name}.bat").into(),
        ]
    }
    #[cfg(not(target_os = "windows"))]
    {
        vec![name.into()]
    }
}

pub(super) fn resolve_developer_tool(name: &str) -> Option<PathBuf> {
    developer_tool_paths().into_iter().find_map(|directory| {
        developer_tool_names(name)
            .into_iter()
            .map(|candidate| directory.join(candidate))
            .find(|candidate| candidate.is_file())
    })
}

pub(super) fn require_developer_tool(name: &str, message: &str) -> Result<PathBuf, ServiceError> {
    resolve_developer_tool(name).ok_or_else(|| safe_error("tool_unavailable", message, false))
}

pub(super) fn developer_tool_path_env() -> OsString {
    env::join_paths(developer_tool_paths())
        .unwrap_or_else(|_| env::var_os("PATH").unwrap_or_default())
}

pub(super) fn scaffold_setup_failure(
    failure: ProcessFailure,
    message: &'static str,
) -> ServiceError {
    match failure.kind {
        ProcessFailureKind::Spawn | ProcessFailureKind::Exit => {
            safe_error("scaffold_failed", message, true)
        }
        _ => *failure.error,
    }
}

pub(super) async fn tool_command(
    operations: &Arc<dyn Operations>,
    operation_id: &str,
    program: OsString,
    args: Vec<OsString>,
    cwd: &Path,
    cancellation: OperationCancellation,
) -> Result<process::ProcessOutput, ProcessFailure> {
    process::run(
        ProcessSpec::new(program, policy::SCAFFOLD)
            .args(args)
            .cwd(cwd)
            .env("PATH", developer_tool_path_env())
            .on_progress(progress_callback(
                operations.clone(),
                operation_id.to_string(),
                "scaffold",
                "Creating repository files…",
            )),
        Some(cancellation),
    )
    .await
}

pub(super) fn available_runtime_installer() -> Option<String> {
    if resolve_developer_tool("brew").is_some() {
        return Some("homebrew".into());
    }
    #[cfg(target_os = "windows")]
    if resolve_developer_tool("winget").is_some() {
        return Some("winget".into());
    }
    None
}

pub(super) fn runtime_install_command(
    requirement: &str,
    installer: &str,
) -> Result<(PathBuf, Vec<OsString>), ServiceError> {
    match installer {
        "homebrew" => Ok((
            require_developer_tool("brew", "Homebrew is not available.")?,
            vec![
                "install".into(),
                if requirement == "node" {
                    "node"
                } else {
                    "python"
                }
                .into(),
            ],
        )),
        #[cfg(target_os = "windows")]
        "winget" => Ok((
            require_developer_tool("winget", "Windows Package Manager is not available.")?,
            vec![
                "install".into(),
                "--id".into(),
                if requirement == "node" {
                    "OpenJS.NodeJS.LTS"
                } else {
                    "Python.Python.3.12"
                }
                .into(),
                "--exact".into(),
                "--accept-package-agreements".into(),
                "--accept-source-agreements".into(),
            ],
        )),
        _ => Err(safe_error(
            "installer_unavailable",
            "No supported installer is available.",
            false,
        )),
    }
}
