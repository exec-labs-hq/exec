//! System and host identity queries.

use serde::Serialize;
pub(crate) mod problem_report;
#[path = "system_voice.rs"]
mod table;
use table::{harness_host_pids, parse_rows, summarize};

#[tauri::command]
pub fn get_local_hostname() -> String {
    gethostname::gethostname().to_string_lossy().to_string()
}

/// One process in Exec's own process tree.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessUsage {
    pub name: String,
    pub rss_bytes: u64,
}

/// Memory and CPU of the agents Exec runs, shells and tools included. Exec itself is excluded.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessResources {
    pub rss_bytes: u64,
    pub cpu_percent: f64,
    pub process_count: u32,
    /// Largest consumers first, at most `TOP_PROCESSES`.
    pub top: Vec<ProcessUsage>,
}

/// Runs `ps` with a fixed argument list (no shell) and returns its pid and output.
fn run_ps(columns: &str) -> Option<(u32, String)> {
    let child = std::process::Command::new("ps")
        .args(["-axo", columns])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    let pid = child.id();
    let output = child.wait_with_output().ok()?;
    output
        .status
        .success()
        .then(|| (pid, String::from_utf8_lossy(&output.stdout).into_owned()))
}

/// Samples the real process table for the agents running below `root`.
fn sample(root: u32) -> Option<ProcessResources> {
    let (ps_pid, table) = run_ps("pid=,ppid=,rss=,pcpu=,comm=")?;
    let (commands_pid, commands) = run_ps("pid=,command=")?;
    // The two `ps` runs measure themselves; they are never an agent's work.
    let mut infrastructure = harness_host_pids(&commands);
    infrastructure.extend([ps_pid, commands_pid]);
    let rows = parse_rows(&table);
    let own_name = std::env::current_exe()
        .ok()
        .and_then(|path| {
            path.file_name()
                .map(|name| name.to_string_lossy().into_owned())
        })
        .unwrap_or_default();
    Some(summarize(&rows, root, &own_name, &infrastructure))
}

/// Reads the process table. Unsupported hosts return `None`.
#[tauri::command]
pub async fn get_process_resources() -> Option<ProcessResources> {
    tauri::async_runtime::spawn_blocking(|| {
        if !cfg!(unix) {
            return None;
        }
        sample(std::process::id())
    })
    .await
    .ok()
    .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn local_hostname_is_non_empty() {
        let name = get_local_hostname();
        assert!(!name.is_empty());
    }

    #[test]
    fn counts_agents_under_exec_but_not_exec_itself() {
        let rows = parse_rows(
            "  10     1  1000  1.5 /Applications/Exec.app/app-native\n\
               11    10  4000  4.0 /Applications/Exec.app/exec-daemon\n\
               12    11  2000  2.0 /usr/local/bin/codex\n\
               13    12   500  0.5 /bin/zsh\n\
               99     1  9000  9.0 /usr/bin/other\n",
        );
        let total = summarize(&rows, 10, "app-native", &HashSet::new());
        assert_eq!(total.process_count, 2);
        assert_eq!(total.rss_bytes, 2500 * 1024);
        assert!((total.cpu_percent - 2.5).abs() < 1e-9);
        assert_eq!(total.top[0].name, "codex");
    }

    #[test]
    fn leaves_out_execd_the_harness_host_and_ps_but_counts_what_agents_run() {
        let rows = parse_rows(
            "  10     1  1000  1.0 /Applications/Exec.app/app-native\n\
               11    10  3000  1.0 /Applications/Exec.app/execd\n\
               12    11  9000  2.0 /usr/local/bin/node\n\
               13    12  8000  3.0 /usr/local/bin/node\n\
               14    13  6000  6.0 /usr/local/bin/claude\n\
               15    11   500  0.5 /bin/zsh\n\
               16    10   200  0.0 /bin/ps\n",
        );
        let infrastructure = HashSet::from([12, 13, 16]);
        let total = summarize(&rows, 10, "app-native", &infrastructure);
        let names: Vec<_> = total.top.iter().map(|usage| usage.name.as_str()).collect();
        assert_eq!(names, ["claude", "zsh"]);
        assert_eq!(total.rss_bytes, 6500 * 1024);
    }

    #[test]
    fn finds_the_harness_host_wrapper_and_its_node_by_entry_file() {
        let pids = harness_host_pids(
            "  5 node /x/.bin/tsx src/harness-host/main.ts\n  6 /usr/bin/node --import l src/harness-host/main.ts\n  7 node other.js\n",
        );
        assert_eq!(pids, HashSet::from([5, 6]));
    }

    #[test]
    fn skips_lines_it_cannot_read() {
        assert!(parse_rows("garbage\n  1 0 x 0.0 y").is_empty());
    }

    /// A private process tree for a real-process test: a shell that starts `script`'s children in its
    /// own process group.
    ///
    /// Why not count the test process's own children: other tests in this binary start and stop
    /// processes at the same time, so a count taken from the test process changes under the
    /// assertion. A tree rooted at a process only this test knows about cannot be disturbed.
    #[cfg(unix)]
    fn private_tree(script: &str) -> std::process::Child {
        use std::os::unix::process::CommandExt;
        std::process::Command::new("/bin/sh")
            .args(["-c", script])
            .process_group(0)
            .spawn()
            .expect("sh starts")
    }

    /// Stops the whole tree, so no `sleep` outlives the test.
    #[cfg(unix)]
    fn end_tree(mut root: std::process::Child) {
        let _ = std::process::Command::new("/bin/kill")
            .args(["-TERM", "--", &format!("-{}", root.id())])
            .status();
        let _ = root.wait();
    }

    /// Waits for the expected process state so a slow `fork` is not mistaken for a miss.
    #[cfg(unix)]
    fn settle(root: u32, matches: impl Fn(&ProcessResources) -> bool) -> ProcessResources {
        for _ in 0..50 {
            let usage = sample(root).expect("ps works");
            if matches(&usage) {
                return usage;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        sample(root).expect("ps works")
    }

    #[cfg(unix)]
    fn count_named(usage: &ProcessResources, name: &str) -> usize {
        usage.top.iter().filter(|p| p.name == name).count()
    }

    #[cfg(unix)]
    #[test]
    fn a_real_process_appears_is_counted_and_drops_when_it_exits() {
        // The shell is the root and is not counted; the two `sleep`s it starts are the agents.
        let root = private_tree("sleep 30 & sleep 30 & wait");
        assert_eq!(
            settle(root.id(), |usage| usage.process_count == 2).process_count,
            2
        );
        let _ = std::process::Command::new("/usr/bin/pkill")
            .args(["-P", &root.id().to_string()])
            .status();
        assert_eq!(
            settle(root.id(), |usage| usage.process_count == 0).process_count,
            0
        );
        end_tree(root);
    }

    #[cfg(unix)]
    #[test]
    fn a_stand_in_harness_host_is_hidden_but_what_it_starts_is_counted() {
        // The inner shell's command line carries the host entry file; its `sleep` stands in for an agent CLI.
        let root = private_tree("sh -c 'sleep 30; true # harness-host/main' & wait");
        let during = settle(root.id(), |usage| {
            usage.process_count == 1 && count_named(usage, "sleep") == 1
        });
        end_tree(root);
        assert_eq!(
            during.process_count, 1,
            "only the child is an agent process"
        );
        assert_eq!(
            count_named(&during, "sh"),
            0,
            "the host itself stays hidden"
        );
        assert_eq!(count_named(&during, "sleep"), 1);
    }
}
