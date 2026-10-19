//! Published documents and their portable recipes are one checked contract.
use super::{catalog::skill_files, discover_all_skills, publish_first_use};
use crate::common::bounded_command::run_bounded;
use crate::store::Store;
use std::{fs, path::Path, process::Command, time::Duration};

#[test]
fn memory_guide_publishes_four_files_and_refreshes_all_supported_destinations() {
    let home = tempfile::tempdir().unwrap();
    let store = Store::open_in_memory().unwrap();
    let parents = [".agents", ".claude", ".gemini/antigravity-cli/builtin"];
    for parent in parents {
        fs::create_dir_all(home.path().join(parent)).unwrap();
    }
    let declared = skill_files("exec-memory-guide").unwrap();
    assert_eq!(declared.len(), 4);
    for file in declared {
        assert!(file.contents.lines().count() < 300);
    }
    publish_first_use(&store, home.path(), 1);
    for parent in parents {
        let root = home.path().join(parent).join("skills/exec-memory-guide");
        for file in declared {
            assert_eq!(
                fs::read_to_string(root.join(file.path)).unwrap(),
                file.contents
            );
        }
    }
    let installation = home.path().join(".agents/skills/exec-memory-guide");
    fs::write(installation.join("tool-reference.md"), "earlier guide").unwrap();
    store
        .record_skill_installation(
            "agents",
            "exec-memory-guide",
            "installed",
            Some("earlier fingerprint"),
            2,
        )
        .unwrap();
    publish_first_use(&store, home.path(), 3);
    assert_eq!(
        fs::read_to_string(installation.join("tool-reference.md")).unwrap(),
        declared[2].contents
    );
    let found = discover_all_skills(&[home.path().to_path_buf()]);
    let guide = found
        .iter()
        .find(|s| s.name == "exec-memory-guide")
        .unwrap();
    assert_eq!(guide.scope, "builtin");
    assert_eq!(guide.label, "Memory guide");
}

#[test]
fn memory_guide_preserves_a_persons_conflicting_skill_directory() {
    let home = tempfile::tempdir().unwrap();
    let directory = home.path().join(".agents/skills/exec-memory-guide");
    fs::create_dir_all(&directory).unwrap();
    fs::write(directory.join("SKILL.md"), "personal instructions").unwrap();
    publish_first_use(&Store::open_in_memory().unwrap(), home.path(), 1);
    assert_eq!(
        fs::read_to_string(directory.join("SKILL.md")).unwrap(),
        "personal instructions"
    );
    assert!(!directory.join("note-format.md").exists());
}

fn quote(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', "'\\''"))
}
fn snippets() -> Vec<&'static str> {
    include_str!("memory_guide/grep-recipes.md")
        .split("```sh\n")
        .skip(1)
        .map(|part| part.split("```").next().unwrap())
        .collect()
}
fn note(id: &str, scope: &str, status: &str, labels: &str) -> String {
    format!("---\nexec-memory: 2\nid: mem_{id}-d086-4870-abc6-725251e8a263\nscope: {scope}\ntitle: Build rule\nstatus: {status}\nlabels: {labels}\napplies_when: package.json edits\nref: package.json\nrevision: 1\ncreated: 2026-10-08T00:00:00Z\ncreated_by: user\nupdated: 2026-10-08T00:00:00Z\nupdated_by: agent:codex\narchived_at: {}\nsuperseded_by: {}\n---\nscript edit\n```yaml\nstatus: active\nlabels: build\nid: mem_ea2db427-d086-4870-abc6-725251e8a263\n```\n", if status == "archived" { "2026-10-08T00:00:00Z" } else { "" }, if status == "superseded" { "mem_ea2db427-d086-4870-abc6-725251e8a263" } else { "" })
}
fn run(root: &Path, lane: &Path, scope: &str, commands: &str) -> String {
    let script = root.join(format!("probe-{}.sh", uuid::Uuid::new_v4()));
    let parts = snippets();
    fs::write(
        &script,
        format!(
            "MEM={}\nPERSONAL={}\n{}\n{}\nLANE={}\nLANE_SCOPE={}\n{}\n",
            quote(lane),
            quote(lane),
            parts[0],
            parts[1],
            quote(lane),
            scope,
            commands
        ),
    )
    .unwrap();
    let mut command = Command::new("/bin/sh");
    command.arg(&script);
    // Each recipe scans many notes through separate awk and rg processes.
    let result = run_bounded(command, Duration::from_secs(30), 64 * 1024).unwrap();
    assert!(
        result.is_success(),
        "recipe command failed: timed_out={}, exit_code={:?}, stderr={}",
        result.timed_out,
        result.exit_code,
        String::from_utf8_lossy(&result.stderr)
    );
    String::from_utf8(result.stdout).unwrap()
}
fn selections(output: &str) -> Vec<String> {
    output
        .lines()
        .map(|line| {
            Path::new(line)
                .file_name()
                .unwrap()
                .to_string_lossy()
                .into_owned()
        })
        .collect()
}
#[test]
fn recipes_select_first_headers_and_exclude_uncertain_or_other_lane_notes() {
    let temp = tempfile::Builder::new()
        .prefix("memory guide ")
        .tempdir()
        .unwrap();
    let root = temp.path().canonicalize().unwrap();
    let lane = root.join("checkout with spaces/memory");
    fs::create_dir_all(&lane).unwrap();
    let active = note("ea2db427", "project", "active", "build");
    let primary = "build script-rule-ea2db427.md";
    fs::write(lane.join(primary), &active).unwrap();
    fs::write(
        lane.join("tools-bbbbbbbb.md"),
        note("bbbbbbbb", "project", "active", "build-tools"),
    )
    .unwrap();
    fs::write(
        lane.join("archived-cccccccc.md"),
        note("cccccccc", "project", "archived", "build"),
    )
    .unwrap();
    fs::write(
        lane.join("superseded-dddddddd.md"),
        note("dddddddd", "project", "superseded", "build"),
    )
    .unwrap();
    let bad = [
        (
            "duplicate",
            active.replace("title: Build rule", "title: Build rule\nstatus: active"),
        ),
        (
            "future",
            active.replace("exec-memory: 2", "exec-memory: 99"),
        ),
        (
            "unknown",
            active.replace("revision: 1", "revision: 1\nunknown: value"),
        ),
        ("conflict", format!("{active}\n<<<<<<< ours\n")),
        ("revision", active.replace("revision: 1\n", "")),
        (
            "revision-overflow",
            active.replace("revision: 1", "revision: 4294967296"),
        ),
        (
            "bad-date",
            active.replace("2026-10-08T00:00:00Z", "2026-02-30T25:00:00Z"),
        ),
        (
            "bad-label",
            active.replace("labels: build", "labels: build_tools"),
        ),
        (
            "long-label",
            active.replace("labels: build", &format!("labels: {}", "b".repeat(33))),
        ),
        (
            "wrong-lane",
            active.replace("scope: project", "scope: personal"),
        ),
        ("oversize", format!("{active}{}", "x".repeat(65536))),
    ];
    for (name, body) in bad {
        fs::write(lane.join(format!("{name}-ea2db427.md")), body).unwrap();
    }
    fs::write(lane.join("MEMORY.md"), &active).unwrap();
    std::os::unix::fs::symlink(lane.join(primary), lane.join("link-ea2db427.md")).unwrap();
    let parts = snippets();
    assert_eq!(parts.len(), 11);
    let expected = [
        vec![primary, "tools-bbbbbbbb.md"],
        vec!["archived-cccccccc.md"],
        vec![primary],
        vec![primary],
        vec![primary, "tools-bbbbbbbb.md"],
        vec![primary, "tools-bbbbbbbb.md"],
        vec![primary, "tools-bbbbbbbb.md"],
        vec![primary, "tools-bbbbbbbb.md"],
    ];
    for (commands, expected) in parts[2..10].iter().zip(expected) {
        assert_eq!(
            selections(&run(&root, &lane, "project", commands)),
            expected,
            "{commands}"
        );
    }
    let header = run(&root, &lane, "project", parts[10]);
    assert_eq!(
        header
            .lines()
            .filter(|line| *line == "status: active")
            .count(),
        1
    );
    assert!(!header.contains("script edit"));
    assert_eq!(
        run(
            &root,
            &lane,
            "project",
            "memory_pick active '^labels: absent$'"
        ),
        ""
    );
    let empty = root.join("empty");
    fs::create_dir(&empty).unwrap();
    assert_eq!(run(&root, &empty, "project", parts[2]), "");
    let personal = root.join("personal");
    fs::create_dir(&personal).unwrap();
    fs::write(
        personal.join(primary),
        note("ea2db427", "personal", "active", "build"),
    )
    .unwrap();
    assert_eq!(
        selections(&run(&root, &personal, "personal", parts[2])),
        vec![primary]
    );
    let linked = root.join("linked lane");
    std::os::unix::fs::symlink(&lane, &linked).unwrap();
    assert_eq!(
        run(&root, &linked, "project", "memory_pick active '^id:' || :"),
        ""
    );
    let ancestor = root.join("linked ancestor");
    std::os::unix::fs::symlink(lane.parent().unwrap(), &ancestor).unwrap();
    assert_eq!(
        run(&root, &ancestor.join("memory"), "project", parts[2]),
        ""
    );
}

#[test]
fn published_guide_teaches_bound_examples_and_note_retrieval() {
    let home = tempfile::tempdir().unwrap();
    fs::create_dir_all(home.path().join(".agents")).unwrap();
    publish_first_use(&Store::open_in_memory().unwrap(), home.path(), 1);
    let guide = home.path().join(".agents/skills/exec-memory-guide");
    for file in ["SKILL.md", "tool-reference.md"] {
        let text = fs::read_to_string(guide.join(file)).unwrap();
        assert!(text.contains("omit `project` and `project_id`"), "{file}");
        assert!(
            text.contains("memory_overview({\"scope\":\"all\"})"),
            "{file}"
        );
        assert!(
            text.contains("memory_retrieve({\"query\":\"distinctive words\",\"scope\":\"all\"})"),
            "{file}"
        );
        assert!(
            text.contains("Use `memory_retrieve` for all note searches and exact reads"),
            "{file}"
        );
    }
}
