//! Contract tests for the `exec-swarm-orchestrator` skill.

use std::collections::BTreeSet;
use std::path::Path;

use crate::orchestration::adhoc_spec::INSTRUCTIONS_MAX_CHARS;
use crate::orchestration::brief::{
    worker_brief, BriefIdentity, BriefKind, IsolationMode, MutationMode,
};
use crate::orchestration::delegation_policy as policy;
use crate::orchestration::outgoing::METRICS_MAX_BYTES;
use crate::store::Store;

use super::catalog::{skill_body, skill_files, skills, SkillFile, MANAGED_MARKER};
use super::orchestrator::SWARM_ORCHESTRATOR_FILES;
use super::publish_first_use;

const NAME: &str = "exec-swarm-orchestrator";

#[test]
fn personal_coordinator_skill_is_published_with_truthful_delegation_guidance() {
    let text = skill_body("exec-personal-coordinator").expect("personal coordinator skill");
    assert!(text.contains("swarm.enabled"));
    assert!(text.contains("dependsOn") && text.contains("builtin_writer"));
    assert!(text.contains("Finished without a report"));
    assert!(text.contains("Partly finished"));
    assert!(
        text.contains("produced relative artifact paths") && text.contains("structured result")
    );
    assert!(text.contains("`artifacts`") && text.contains("`kind=result`"));
    assert!(text.contains("swarm_off") && text.contains("duplicate_name"));
    assert!(!text.contains('\u{2014}'));
}
const FILE_NAMES: [&str; 10] = [
    "SKILL.md",
    "normal-swarm.md",
    "rsi-swarm.md",
    "swarm-archiver.md",
    "delegating.md",
    "steering-and-questions.md",
    "worker-side.md",
    "recipes.md",
    "scale-and-budgets.md",
    "failure-recovery.md",
];
const MCP_TOOLS: [&str; 12] = [
    "orchestration_catalog",
    "orchestration_delegate",
    "orchestration_send",
    "orchestration_status",
    "orchestration_wait",
    "orchestration_report",
    "orchestration_stop",
    "orchestration_lease",
    "artifact_open",
    "artifact_write",
    "artifact_patch",
    "artifact_inspect",
];

fn files() -> &'static [SkillFile] {
    skill_files(NAME).expect("the swarm orchestrator skill is registered")
}

fn file(path: &str) -> &'static str {
    files().iter().find(|f| f.path == path).unwrap().contents
}

fn briefs() -> Vec<String> {
    let mut out = Vec::new();
    for isolation in [IsolationMode::Shared, IsolationMode::Worktree] {
        for kind in [
            BriefKind::Managed,
            BriefKind::TerminalTools,
            BriefKind::TerminalObserved,
        ] {
            let id = BriefIdentity {
                path: "/root/a",
                role_name: "Implementer",
                parent_path: "/root",
                can_delegate: true,
                mutation: MutationMode::Mutating,
                isolation,
                holds_lease: true,
                port_offset: Some(10),
            };
            out.push(worker_brief(&id, kind));
        }
    }
    out
}

fn backticked(text: &str) -> BTreeSet<String> {
    text.split('`')
        .skip(1)
        .step_by(2)
        .map(str::to_string)
        .collect()
}

fn rust_sources(dir: &Path, out: &mut String) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if path.is_dir() {
            if name != "target" && name != "node_modules" {
                rust_sources(&path, out);
            }
        } else if name.ends_with(".rs") && !name.contains("test") {
            out.push_str(&std::fs::read_to_string(&path).unwrap_or_default());
        }
    }
}

#[test]
fn swarm_orchestrator_skill_files_snapshot() {
    assert_eq!(skills().len(), 10);
    let declared: Vec<&str> = files().iter().map(|f| f.path).collect();
    assert_eq!(declared, FILE_NAMES);
    for f in files() {
        assert!(!f.contents.trim().is_empty(), "{} is empty", f.path);
    }
    assert_eq!(files().len(), SWARM_ORCHESTRATOR_FILES.len());
    assert!(std::ptr::eq(skill_body(NAME).unwrap(), files()[0].contents));
    assert!(file("SKILL.md").starts_with("---\nname: exec-swarm-orchestrator\n"));
}

#[test]
fn skill_mentions_only_existing_tools_and_codes() {
    let mut texts: Vec<&str> = files().iter().map(|f| f.contents).collect();
    let rendered = briefs();
    texts.extend(rendered.iter().map(String::as_str));
    for text in texts {
        for token in backticked(text) {
            let looks_like_tool =
                token.starts_with("orchestration_") || token.starts_with("artifact_");
            if looks_like_tool && token.chars().all(|c| c.is_ascii_lowercase() || c == '_') {
                assert!(MCP_TOOLS.contains(&token.as_str()), "unknown tool {token}");
            }
        }
    }

    let mut sources = String::new();
    rust_sources(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."),
        &mut sources,
    );
    let table = file("failure-recovery.md");
    let section = table
        .split("## Complete Tool Error Code Reference")
        .nth(1)
        .unwrap();
    let section = section.split("\n## ").next().unwrap();
    let mut seen = 0;
    for line in section.lines().filter(|l| l.starts_with("| `")) {
        let cell = line.split('|').nth(1).unwrap();
        for code in backticked(cell) {
            seen += 1;
            assert!(
                sources.contains(&format!("\"{code}\"")),
                "error code {code} is not defined anywhere in the Rust sources"
            );
        }
    }
    assert!(seen >= 25, "the error table lost rows");
}

#[test]
fn skill_numbers_match_constants() {
    let text = file("scale-and-budgets.md");
    let pinned = [
        format!("`{}`", policy::MAX_DELEGATION_DEPTH),
        format!("`{}`", policy::MAX_WORKTREE_DEPTH),
        format!("`{}`", policy::MAX_RSI_WORKTREES_PER_COHORT),
        format!("`{}`", policy::PARENT_WINDOW_DEFAULT),
        format!("`{}`", policy::PARENT_WINDOW_MAX),
        format!("`{}`", policy::MAX_ACTIVE_WORKERS_IN_RUN),
        format!("`{}`", policy::TASK_MAX_CHARS),
        format!("`{}`", policy::MESSAGE_MAX_CHARS),
        format!("`{}`", INSTRUCTIONS_MAX_CHARS),
        format!("`{METRICS_MAX_BYTES}`"),
        "`+10`".to_string(),
        "`+40`".to_string(),
        "`64`".to_string(),
        "`256`".to_string(),
        "`100`".to_string(),
        "`10,000`".to_string(),
    ];
    for needle in pinned {
        assert!(
            text.contains(&needle),
            "scale-and-budgets.md lacks {needle}"
        );
    }
    assert_eq!(policy::QUEUE_STALE_AFTER_MS, 24 * 60 * 60 * 1000);
    assert!(text.contains("24 h"));
    assert_eq!(policy::PARENT_LEASE_MS, 10 * 60 * 1000);
    assert!(text.contains("10 min"));
}

#[test]
fn skill_has_no_legacy_or_forbidden_words() {
    let banned = [
        "execctl",
        "status.json",
        ".exec/runs",
        "exec-worker",
        "exec-orchestrator",
        "\u{2014}",
        "sidecar",
        "local service",
        "handshake",
        "transport",
        "rejected",
        "bridge",
        "catching up",
    ];
    for f in files() {
        let lower = f.contents.to_lowercase();
        for word in banned {
            assert!(!lower.contains(word), "{} contains {word:?}", f.path);
        }
    }
}

#[test]
fn skill_core_is_under_200_lines_and_each_file_under_300() {
    for f in files() {
        let limit = if f.path == "SKILL.md" { 200 } else { 300 };
        assert!(f.contents.lines().count() < limit, "{} is too long", f.path);
    }
}

#[test]
fn skill_description_names_both_positions_and_modes() {
    let core = file("SKILL.md");
    let frontmatter = core.split("\n---").next().unwrap();
    for needle in [
        "single helper agent",
        "Normal Swarm",
        "RSI Swarm",
        "Artifact",
        "EXEC WORKER BRIEF",
    ] {
        assert!(frontmatter.contains(needle), "frontmatter lacks {needle}");
    }
}

#[test]
fn withdrawal_removes_managed_exec_worker_and_exec_orchestrator_only() {
    let home = std::env::temp_dir().join(format!("exec-swarm-{}", uuid::Uuid::new_v4()));
    let store = Store::open_in_memory().unwrap();
    for name in ["exec-orchestrator", "exec-worker"] {
        let directory = home.join(".agents/skills").join(name);
        std::fs::create_dir_all(&directory).unwrap();
        std::fs::write(directory.join(MANAGED_MARKER), "").unwrap();
        std::fs::write(
            directory.join("SKILL.md"),
            format!("---\nname: {name}\n---\n"),
        )
        .unwrap();
        store
            .record_skill_installation("agents", name, "installed", None, 1)
            .unwrap();
    }
    let theirs = home.join(".claude/skills/exec-orchestrator");
    std::fs::create_dir_all(&theirs).unwrap();
    std::fs::write(theirs.join("SKILL.md"), "my own notes").unwrap();

    publish_first_use(&store, &home, 2);

    for name in ["exec-orchestrator", "exec-worker"] {
        assert!(!home.join(".agents/skills").join(name).exists());
    }
    assert_eq!(
        std::fs::read_to_string(theirs.join("SKILL.md")).unwrap(),
        "my own notes"
    );
    for path in FILE_NAMES {
        let installed = home.join(".agents/skills").join(NAME).join(path);
        assert!(installed.is_file(), "{path} was not installed");
    }
    let _ = std::fs::remove_dir_all(&home);
}
