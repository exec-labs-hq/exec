use std::fs;
use std::path::PathBuf;

use super::discovery::{discover_all_skills, find_skill_body};

struct TempDir {
    path: PathBuf,
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn tempdir() -> TempDir {
    let path = std::env::temp_dir().join(format!("exec-disc-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&path).unwrap();
    TempDir { path }
}

#[test]
fn discovery_includes_built_ins_when_no_roots_given() {
    let skills = discover_all_skills(&[]);
    assert!(skills.iter().any(|s| s.name == "exec-orchestrator"));
    assert!(skills.iter().any(|s| s.name == "exec-worker"));
    assert!(skills.iter().any(|s| s.name == "exec-reviewer-guide"));
    assert!(skills.iter().any(|s| {
        s.name == "exec-planner-guide"
            && s.label == "Planner guide"
            && s.description == "Write a detailed plan folder an agent can follow without drifting."
    }));

    assert!(skills.iter().all(|skill| skill.name != "exec-mcp-tools"));
    assert!(find_skill_body(&[], "exec-mcp-tools").is_none());
}

#[test]
fn discovery_scans_both_agents_and_claude_folders() {
    let root = tempdir();
    let agents_skill = root.path.join(".agents/skills/custom-task");
    fs::create_dir_all(&agents_skill).unwrap();
    fs::write(
        agents_skill.join("SKILL.md"),
        "---\nname: custom-task\ndescription: Custom automation task.\n---\n# Custom Task\n",
    )
    .unwrap();

    let claude_skill = root.path.join(".claude/skills/custom-task");
    fs::create_dir_all(&claude_skill).unwrap();
    fs::write(claude_skill.join("SKILL.md"), "# Custom Task\n").unwrap();

    let skills = discover_all_skills(std::slice::from_ref(&root.path));
    let custom = skills
        .iter()
        .find(|s| s.name == "custom-task")
        .expect("skill found");

    assert_eq!(custom.description, "Custom automation task.");
    assert_eq!(
        custom.sources,
        vec!["agents".to_string(), "claude".to_string()]
    );
    assert_eq!(custom.scope, "workspace");

    let body = find_skill_body(std::slice::from_ref(&root.path), "custom-task");
    assert!(body.unwrap().contains("Custom automation task"));
}
