//! System and host identity queries.

use serde::Serialize;
use std::collections::{HashMap, HashSet};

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

const TOP_PROCESSES: usize = 5;

struct Row {
    pid: u32,
    ppid: u32,
    rss_kb: u64,
    cpu: f64,
    name: String,
}

fn parse_rows(output: &str) -> Vec<Row> {
    output
        .lines()
        .filter_map(|line| {
            let mut parts = line.split_whitespace();
            let pid = parts.next()?.parse().ok()?;
            let ppid = parts.next()?.parse().ok()?;
            let rss_kb = parts.next()?.parse().ok()?;
            let cpu = parts.next()?.parse().ok()?;
            let command = parts.collect::<Vec<_>>().join(" ");
            let name = command.rsplit('/').next().unwrap_or(&command).to_string();
            (!name.is_empty()).then_some(Row {
                pid,
                ppid,
                rss_kb,
                cpu,
                name,
            })
        })
        .collect()
}

/// Exec's own binaries (the app, execd, memoryd and the other `exec-*` services).
fn is_exec_owned(name: &str, own_name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    name == own_name || lower == "exec" || lower == "execd" || lower.starts_with("exec-")
}

/// Sums the agent processes under `root`. `infrastructure` holds Exec's own helper pids that carry
/// no Exec-looking name (the Harness Host runs as `node`). Pure so the tree walk is testable without a process table.
fn summarize(
    rows: &[Row],
    root: u32,
    own_name: &str,
    infrastructure: &HashSet<u32>,
) -> ProcessResources {
    let mut children: HashMap<u32, Vec<&Row>> = HashMap::new();
    for row in rows {
        children.entry(row.ppid).or_default().push(row);
    }
    let mut seen = HashSet::from([root]);
    let mut queue = vec![root];
    let mut members: Vec<&Row> = Vec::new();
    while let Some(pid) = queue.pop() {
        if let Some(row) = rows.iter().find(|row| row.pid == pid) {
            if pid != root && !infrastructure.contains(&pid) && !is_exec_owned(&row.name, own_name)
            {
                members.push(row);
            }
        }
        for child in children.get(&pid).into_iter().flatten() {
            if seen.insert(child.pid) {
                queue.push(child.pid);
            }
        }
    }
    members.sort_by(|a, b| b.rss_kb.cmp(&a.rss_kb).then_with(|| a.pid.cmp(&b.pid)));
    ProcessResources {
        rss_bytes: members.iter().map(|row| row.rss_kb * 1024).sum(),
        cpu_percent: members.iter().map(|row| row.cpu).sum(),
        process_count: members.len() as u32,
        top: members
            .iter()
            .take(TOP_PROCESSES)
            .map(|row| ProcessUsage {
                name: row.name.clone(),
                rss_bytes: row.rss_kb * 1024,
            })
            .collect(),
    }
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

/// The Harness Host is the one Exec process that is just `node` (or `tsx`), found by its entry file.
fn harness_host_pids(commands: &str) -> HashSet<u32> {
    commands
        .lines()
        .filter(|line| line.contains("harness-host/main"))
        .filter_map(|line| line.split_whitespace().next()?.parse().ok())
        .collect()
}

/// Reads the process table. Unsupported hosts return `None`.
#[tauri::command]
pub async fn get_process_resources() -> Option<ProcessResources> {
    tauri::async_runtime::spawn_blocking(|| {
        if !cfg!(unix) {
            return None;
        }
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
        Some(summarize(
            &rows,
            std::process::id(),
            &own_name,
            &infrastructure,
        ))
    })
    .await
    .ok()
    .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
