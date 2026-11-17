use super::super::sign_in_terminal_macos::{is_valid_tty_name, select_tty_child_pids};
use super::*;

#[test]
#[cfg(unix)]
fn vendor_install_locations_are_available_to_sign_in_without_shell_refresh() {
    const CHILD_FLAG: &str = "EXEC_SIGN_IN_PATH_TEST_CHILD";
    let vendors = [
        (".grok/bin", "grok"),
        (".kimi-code/bin", "kimi"),
        (".opencode/bin", "opencode"),
    ];
    if std::env::var_os(CHILD_FLAG).is_some() {
        let home = PathBuf::from(std::env::var_os("HOME").unwrap());
        for (relative, binary) in vendors {
            assert_eq!(
                resolve_sign_in_executable(None, binary),
                home.join(relative).join(binary)
            );
        }
        return;
    }
    use std::os::unix::fs::PermissionsExt;
    let home = tempfile::tempdir().unwrap();
    for (relative, binary) in vendors {
        let dir = home.path().join(relative);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(binary);
        std::fs::write(&path, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let result = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "harness_host::runtime::operations::sign_in_launcher::tests::vendor_install_locations_are_available_to_sign_in_without_shell_refresh", "--nocapture"])
        .env(CHILD_FLAG, "1").env("HOME", home.path()).env("PATH", "")
        .output().unwrap();
    assert!(
        result.status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&result.stdout),
        String::from_utf8_lossy(&result.stderr)
    );
}

#[test]
fn all_twelve_managed_agents_have_audited_sign_in_specs() {
    for id in [
        "claude_code",
        "codex",
        "pi",
        "opencode",
        "copilot",
        "kimi_code",
        "grok_build",
        "antigravity_cli",
        "cursor",
        "muse_code",
        "hermes",
        "omp",
    ] {
        let spec = sign_in_spec_for_harness(id).expect(id);
        assert!(!spec.default_binary.is_empty());
    }
    assert!(sign_in_spec_for_harness("command_code").is_none());
    assert!(sign_in_spec_for_harness("unknown").is_none());
}

#[test]
fn tty_child_selector_preserves_login_and_shell_while_selecting_sign_in_children() {
    let with_login = "\
  84526 83702 /usr/bin/login
  84541 84526 -/bin/zsh
  84606 84541 node node /opt/bin/codex login
  84610 84606 /opt/bin/codex /opt/bin/codex login
";
    assert_eq!(select_tty_child_pids(with_login, 99999), vec![84606, 84610]);

    let direct_shell = "\
  93404   842 /bin/zsh
  19871 93404 claude claude auth login
";
    assert_eq!(select_tty_child_pids(direct_shell, 99999), vec![19871]);

    let idle_tab = "\
  84526 83702 /usr/bin/login
  84541 84526 -/bin/zsh
";
    assert!(select_tty_child_pids(idle_tab, 99999).is_empty());
}

#[test]
fn tty_child_selector_refuses_unrelated_user_work_and_only_trusts_agent_roots() {
    for command in ["vim", "cargo", "ssh", "node unrelated.js"] {
        let table = format!("100 1 /bin/zsh -zsh\n101 100 {command}\n");
        assert!(select_tty_child_pids(&table, 999).is_empty(), "{command}");
    }
    let mixed = "100 1 /bin/zsh -zsh\n101 100 codex codex login\n102 100 vim vim work.txt\n";
    assert!(select_tty_child_pids(mixed, 999).is_empty());
    let node_agent = "100 1 /bin/zsh -zsh\n101 100 node /usr/bin/node /opt/bin/claude auth login\n102 101 /opt/bin/claude /opt/bin/claude auth login\n";
    assert_eq!(select_tty_child_pids(node_agent, 999), vec![101, 102]);
    let forged = "100 1 /bin/zsh -zsh\n101 100 vim vim /tmp/codex\n";
    assert!(select_tty_child_pids(forged, 999).is_empty());
}

#[test]
fn tty_child_selector_refuses_unrelated_descendants_even_under_known_login() {
    for command in [
        "ssh ssh production",
        "vim vim work.txt",
        "cargo cargo build",
        "helper helper",
        "node node unrelated.js",
        "codex codex exec build",
    ] {
        let table = format!("100 1 /bin/zsh -zsh\n101 100 codex codex login\n102 101 {command}\n");
        assert!(select_tty_child_pids(&table, 999).is_empty(), "{command}");
    }
}

#[test]
fn tty_child_selector_does_not_claim_regular_same_agent_jobs_or_ambiguous_bare_agents() {
    for command in [
        "codex codex exec build",
        "claude claude -p summarize",
        "node node /opt/bin/codex exec build",
        "pi pi",
        "agy agy",
    ] {
        let table = format!("100 1 /bin/zsh -zsh\n101 100 {command}\n");
        assert!(select_tty_child_pids(&table, 999).is_empty(), "{command}");
    }
    for id in [
        "claude_code",
        "codex",
        "copilot",
        "cursor",
        "kimi_code",
        "grok_build",
        "muse_code",
        "hermes",
        "omp",
        "opencode",
    ] {
        let spec = sign_in_spec_for_harness(id).unwrap();
        let table = format!(
            "100 1 /bin/zsh -zsh\n101 100 {} {} {}\n",
            spec.default_binary,
            spec.default_binary,
            spec.args.join(" ")
        );
        assert_eq!(select_tty_child_pids(&table, 999), vec![101], "{id}");
    }
}

#[cfg(target_os = "macos")]
#[test]
fn sign_in_script_retires_unrelated_titles_without_global_keystrokes_or_closing_windows() {
    let (probe, launch) = super::super::sign_in_terminal_macos::terminal_script_snapshot();
    assert!(!launch.contains("System Events"));
    assert!(!launch.contains("keystroke"));
    assert!(launch.contains("or (busy of t)"));
    assert!(launch.contains("repeat 15 times"));
    assert!(!probe.contains("close w") && !launch.contains("close w"));
    assert!(launch.contains("set custom title of t to \"\""));
    assert!(launch
        .contains("targetTty is not \"\" and (tty of t as text) is targetTty and not (busy of t)"));
    assert!(launch.contains("do script (\"clear; \" & cmdText) in targetTab"));
}

#[test]
fn tty_name_validation_rejects_flags_and_paths() {
    assert!(is_valid_tty_name("/dev/ttys014"));
    assert!(is_valid_tty_name("ttys014"));
    assert!(!is_valid_tty_name(""));
    assert!(!is_valid_tty_name("-a"));
    assert!(!is_valid_tty_name("/dev/ttys014;rm"));
}
