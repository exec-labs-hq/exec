//! Pure process-table parsing and tree summing behind `get_process_resources`.

use super::{ProcessResources, ProcessUsage};
use std::collections::{HashMap, HashSet};

/// Largest consumers first, at most this many.
const TOP_PROCESSES: usize = 5;

pub(super) struct Row {
    pid: u32,
    ppid: u32,
    rss_kb: u64,
    cpu: f64,
    name: String,
}

pub(super) fn parse_rows(output: &str) -> Vec<Row> {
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
pub(super) fn summarize(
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

/// The Harness Host is the one Exec process that is just `node` (or `tsx`), found by its entry file.
pub(super) fn harness_host_pids(commands: &str) -> HashSet<u32> {
    commands
        .lines()
        .filter(|line| line.contains("harness-host/main"))
        .filter_map(|line| line.split_whitespace().next()?.parse().ok())
        .collect()
}
