//! Only a known sign-in executable can establish ownership of a TTY child tree.
use std::collections::HashSet;

struct Process<'a> {
    pid: u32,
    parent: u32,
    comm: &'a str,
    args: String,
}

fn basename(command: &str) -> &str {
    command
        .rsplit('/')
        .next()
        .unwrap_or(command)
        .trim_start_matches('-')
}

fn is_sign_in_root(process: &Process<'_>) -> bool {
    let mut argv = process.args.split_whitespace();
    let Some(executable) = argv.next() else {
        return false;
    };
    if basename(executable) != basename(process.comm) {
        return false;
    }
    let binary = if matches!(
        basename(process.comm),
        "node" | "nodejs" | "bun" | "python" | "python3"
    ) {
        let Some(script) = argv.next() else {
            return false;
        };
        basename(script)
    } else {
        basename(process.comm)
    };
    let harness = match binary {
        "claude" => "claude_code",
        "codex" => "codex",
        "copilot" => "copilot",
        "cursor-agent" => "cursor",
        "kimi" => "kimi_code",
        "grok" => "grok_build",
        "muse" => "muse_code",
        "hermes" => "hermes",
        "omp" => "omp",
        "opencode" => "opencode",
        // Exec opens these interactively without auth-specific arguments. Their
        // process names alone cannot distinguish sign-in from the person's work.
        _ => return false,
    };
    let Some(spec) = super::super::sign_in_launcher::sign_in_spec_for_harness(harness) else {
        return false;
    };
    !spec.args.is_empty() && argv.eq(spec.args.iter().copied())
}

pub(super) fn owned_sign_in_children(
    table: &str,
    self_pid: u32,
    previous: &[(u32, String)],
) -> Option<Vec<(u32, String)>> {
    let mut rows = Vec::new();
    for line in table.lines().filter(|line| !line.trim().is_empty()) {
        let mut fields = line.split_whitespace();
        let pid = fields.next()?.parse::<u32>().ok()?;
        if pid <= 1 {
            return None;
        }
        let parent = fields.next()?.parse().ok()?;
        let comm = fields.next()?;
        rows.push(Process {
            pid,
            parent,
            comm,
            args: fields.collect::<Vec<_>>().join(" "),
        });
    }
    if rows.is_empty() {
        return None;
    }
    let ids: HashSet<u32> = rows.iter().map(|row| row.pid).collect();
    let mut protected = HashSet::from([self_pid]);
    let mut logins = HashSet::new();
    for row in &rows {
        if !ids.contains(&row.parent)
            && matches!(basename(row.comm), "login" | "zsh" | "bash" | "fish" | "sh")
        {
            protected.insert(row.pid);
            if basename(row.comm) == "login" {
                logins.insert(row.pid);
            }
        }
    }
    for row in &rows {
        if logins.contains(&row.parent)
            && matches!(basename(row.comm), "zsh" | "bash" | "fish" | "sh")
        {
            protected.insert(row.pid);
        }
    }
    let signature = |row: &Process<'_>| format!("{} {}", row.comm, row.args);
    let mut owned = HashSet::new();
    loop {
        let before = owned.len();
        for row in &rows {
            if !protected.contains(&row.pid)
                && (((protected.contains(&row.parent) || owned.contains(&row.parent))
                    && is_sign_in_root(row))
                    || previous
                        .iter()
                        .any(|(pid, command)| *pid == row.pid && *command == signature(row)))
            {
                owned.insert(row.pid);
            }
        }
        if before == owned.len() {
            break;
        }
    }
    // One unrelated process makes the entire tab unavailable for reuse.
    if rows
        .iter()
        .any(|row| !protected.contains(&row.pid) && !owned.contains(&row.pid))
    {
        return None;
    }
    Some(
        rows.iter()
            .filter(|row| owned.contains(&row.pid))
            .map(|row| (row.pid, signature(row)))
            .collect(),
    )
}
