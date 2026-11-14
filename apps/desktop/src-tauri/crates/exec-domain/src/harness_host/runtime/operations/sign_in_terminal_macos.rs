//! Single-window macOS Terminal launcher for vendor sign-in flows.
//!
//! Ensures clicking "Sign in" or "Open sign-in again" always uses at most one
//! dedicated Exec sign-in Terminal window:
//! - On cold launch (`Terminal.app` not running), reuses Terminal's startup
//!   window instead of creating a second `do script` window.
//! - When `Terminal.app` is running in the Dock with zero windows, runs
//!   `do script` before `activate` so Cocoa reopen never spawns a blank twin.
//! - Repeated clicks stop only verified auth/login commands and reuse that tab.
//!   Unrelated or ambiguous work keeps running and loses only the Exec title.

use std::ffi::OsString;
use std::path::Path;
use std::time::Duration;

use crate::operation::policy::OperationPolicy;
use crate::operation::process::{self, ProcessSpec};
use crate::reliability::ServiceError;
#[path = "sign_in_terminal_processes.rs"]
mod process_ownership;
use process_ownership::owned_sign_in_children;

#[cfg(target_os = "macos")]
const EXEC_SIGN_IN_TAB_TITLE: &str = "Exec Agent Sign-In";

#[cfg(target_os = "macos")]
const SIGN_IN_SCRIPT_POLICY: OperationPolicy = OperationPolicy {
    inactivity_timeout: Duration::from_secs(8),
    hard_timeout: Duration::from_secs(10),
    cancel_grace: Duration::from_secs(1),
    cleanup_timeout: Duration::from_secs(2),
};

#[cfg(target_os = "macos")]
const APPLESCRIPT_PROBE_SIGN_IN_TAB: &str = r#"on run argv
  set titleTag to item 1 of argv
  if not (application "Terminal" is running) then return ""
  set foundInfo to ""
  tell application "Terminal"
    repeat with w in windows
      try
        repeat with t in tabs of w
          try
            if (custom title of t as text) is titleTag then
              if foundInfo is "" then
                set foundInfo to (tty of t as text) & tab & (busy of t as text)
              else if not (busy of t) and (count of tabs of w) is 1 then
                set custom title of t to ""
              end if
            end if
          end try
        end repeat
      end try
    end repeat
  end tell
  return foundInfo
end run"#;

#[cfg(target_os = "macos")]
const APPLESCRIPT_LAUNCH_SINGLE_WINDOW: &str = r#"on run argv
  set titleTag to item 1 of argv
  set targetTty to item 2 of argv
  set quotedParts to {}
  repeat with idx from 3 to (count of argv)
    set end of quotedParts to quoted form of (item idx of argv as text)
  end repeat
  set AppleScript's text item delimiters to " "
  set cmdText to quotedParts as text
  set wasRunning to application "Terminal" is running
  tell application "Terminal"
    if not wasRunning then
      activate
      repeat 25 times
        if (count of windows) > 0 then exit repeat
        delay 0.04
      end repeat
    end if
    set targetTab to missing value
    repeat with w in windows
      repeat with t in tabs of w
        if targetTty is not "" and (tty of t as text) is targetTty then
          repeat 15 times
            if not (busy of t) then exit repeat
            delay 0.04
          end repeat
        end if
        if (custom title of t as text) is titleTag and (targetTty is "" or (tty of t as text) is not targetTty or (busy of t)) then
          set custom title of t to ""
        end if
        if targetTty is not "" and (tty of t as text) is targetTty and not (busy of t) then
          set targetTab to t
          set miniaturized of w to false
          set selected of t to true
          set index of w to 1
          exit repeat
        end if
      end repeat
      if targetTab is not missing value then exit repeat
    end repeat
    if targetTab is missing value and not wasRunning and (count of windows) > 0 then
      if not (busy of selected tab of front window) then set targetTab to selected tab of front window
    end if
    if targetTab is missing value then set targetTab to do script ""
    if busy of targetTab then error "Sign-in tab is busy"
    do script ("clear; " & cmdText) in targetTab
    set custom title of targetTab to titleTag
    set title displays custom title of targetTab to true
    activate
  end tell
end run"#;

#[cfg(target_os = "macos")]
pub(super) async fn launch_in_single_macos_terminal(
    executable: &Path,
    args: &[&str],
) -> Result<(), ServiceError> {
    let existing_tty = prepare_existing_sign_in_tab().await;

    let mut osascript_args: Vec<OsString> = vec![
        "-e".into(),
        APPLESCRIPT_LAUNCH_SINGLE_WINDOW.into(),
        "--".into(),
        EXEC_SIGN_IN_TAB_TITLE.into(),
        existing_tty.unwrap_or_default().into(),
        executable.as_os_str().to_owned(),
    ];
    for arg in args {
        osascript_args.push((*arg).into());
    }

    process::run(
        ProcessSpec::new("/usr/bin/osascript", SIGN_IN_SCRIPT_POLICY)
            .args(osascript_args)
            .output_limit_bytes(16 * 1024),
        None,
    )
    .await
    .ok()
    .filter(|out| out.exit_code == Some(0))
    .map(|_| ())
    .ok_or_else(|| {
        ServiceError::new(
            "sign_in_launch_failed",
            "Exec could not open Terminal for agent sign-in.",
            true,
        )
    })
}

#[cfg(target_os = "macos")]
async fn prepare_existing_sign_in_tab() -> Option<String> {
    let probe = process::run(
        ProcessSpec::new("/usr/bin/osascript", SIGN_IN_SCRIPT_POLICY)
            .args([
                "-e",
                APPLESCRIPT_PROBE_SIGN_IN_TAB,
                "--",
                EXEC_SIGN_IN_TAB_TITLE,
            ])
            .output_limit_bytes(4 * 1024),
        None,
    )
    .await
    .ok()?;

    if probe.exit_code != Some(0) || probe.stdout_truncated {
        return None;
    }
    let line = probe.stdout.trim();
    let (tty, busy_str) = line.split_once('\t')?;
    if !is_valid_tty_name(tty) {
        return None;
    }
    if busy_str.eq_ignore_ascii_case("true") && !clear_busy_sign_in_tty(tty).await {
        return None;
    }
    Some(tty.to_owned())
}

#[cfg(target_os = "macos")]
async fn clear_busy_sign_in_tty(tty: &str) -> bool {
    let Some(initial) = query_tty_children(tty, &[]).await else {
        return false;
    };
    if initial.is_empty() {
        return true;
    }
    signal_pids(
        "-TERM",
        &initial.iter().map(|(pid, _)| *pid).collect::<Vec<_>>(),
    )
    .await;
    for _ in 0..8 {
        tokio::time::sleep(Duration::from_millis(40)).await;
        let Some(remaining) = query_tty_children(tty, &initial).await else {
            return false;
        };
        if remaining.is_empty() {
            return true;
        }
    }
    let Some(remaining) = query_tty_children(tty, &initial).await else {
        return false;
    };
    signal_pids(
        "-KILL",
        &remaining.iter().map(|(pid, _)| *pid).collect::<Vec<_>>(),
    )
    .await;
    for _ in 0..8 {
        tokio::time::sleep(Duration::from_millis(40)).await;
        let Some(remaining) = query_tty_children(tty, &initial).await else {
            return false;
        };
        if remaining.is_empty() {
            return true;
        }
    }
    false
}

#[cfg(target_os = "macos")]
async fn query_tty_children(tty: &str, previous: &[(u32, String)]) -> Option<Vec<(u32, String)>> {
    let out = process::run(
        ProcessSpec::new("/bin/ps", SIGN_IN_SCRIPT_POLICY)
            .args(["-o", "pid=,ppid=,comm=,args=", "-t", tty])
            .output_limit_bytes(16 * 1024),
        None,
    )
    .await
    .ok()?;
    if out.exit_code != Some(0) || out.stdout_truncated {
        return None;
    }
    owned_sign_in_children(&out.stdout, std::process::id(), previous)
}

#[cfg(target_os = "macos")]
async fn signal_pids(signal_flag: &str, pids: &[u32]) {
    let mut kill_args = Vec::with_capacity(pids.len() + 1);
    kill_args.push(signal_flag.to_owned());
    for pid in pids {
        kill_args.push(pid.to_string());
    }
    let _ = process::run(
        ProcessSpec::new("/bin/kill", SIGN_IN_SCRIPT_POLICY)
            .args(kill_args)
            .output_limit_bytes(4 * 1024),
        None,
    )
    .await;
}

pub(super) fn is_valid_tty_name(tty: &str) -> bool {
    let rest = tty
        .strip_prefix("/dev/tty")
        .or_else(|| tty.strip_prefix("tty"));
    matches!(rest, Some(suffix) if !suffix.is_empty() && suffix.len() <= 24 && suffix.chars().all(|c| c.is_ascii_alphanumeric()))
}

#[cfg(test)]
pub(super) fn select_tty_child_pids(ps_stdout: &str, self_pid: u32) -> Vec<u32> {
    owned_sign_in_children(ps_stdout, self_pid, &[])
        .unwrap_or_default()
        .into_iter()
        .map(|(pid, _)| pid)
        .collect()
}

#[cfg(all(test, target_os = "macos"))]
pub(super) fn terminal_script_snapshot() -> (&'static str, &'static str) {
    (
        APPLESCRIPT_PROBE_SIGN_IN_TAB,
        APPLESCRIPT_LAUNCH_SINGLE_WINDOW,
    )
}
