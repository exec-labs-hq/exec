use super::*;
use crate::exec::{MANAGED_BLOCK_END, MANAGED_BLOCK_START};
use crate::fs::sha256_hex;
fn read(folder: &Path, name: &str) -> String {
    std::fs::read_to_string(folder.join(name)).unwrap()
}

#[test]
fn a_folder_without_instructions_reads_as_empty() {
    let dir = tempfile::tempdir().unwrap();
    let got = read_agent_instructions(dir.path()).unwrap();
    assert_eq!(
        got,
        AgentInstructions {
            content: String::new(),
            exists: false,
            sha256: None,
        }
    );
}

#[test]
fn saving_creates_agents_md_and_a_claude_md_that_imports_it() {
    let dir = tempfile::tempdir().unwrap();
    let saved = save_agent_instructions(dir.path(), "  Be brief.\n").unwrap();
    assert_eq!(
        saved,
        AgentInstructions {
            content: "Be brief.".into(),
            exists: true,
            sha256: Some(sha256_hex(b"Be brief.\n")),
        }
    );
    assert_eq!(read(dir.path(), AGENTS_FILE), "Be brief.\n");
    assert_eq!(read(dir.path(), CLAUDE_FILE), "@AGENTS.md\n");
}

#[test]
fn the_managed_block_is_kept_and_never_shown_in_the_text_box() {
    let dir = tempfile::tempdir().unwrap();
    let block = format!("{MANAGED_BLOCK_START}\nExec stuff\n{MANAGED_BLOCK_END}");
    std::fs::write(dir.path().join(AGENTS_FILE), format!("Mine.\n\n{block}\n")).unwrap();
    assert_eq!(
        read_agent_instructions(dir.path()).unwrap().content,
        "Mine."
    );
    save_agent_instructions(dir.path(), "Changed.").unwrap();
    assert_eq!(
        read(dir.path(), AGENTS_FILE),
        format!("Changed.\n\n{block}\n")
    );
}

#[test]
fn text_with_exec_markers_or_too_long_is_refused_without_writing() {
    let dir = tempfile::tempdir().unwrap();
    for bad in [
        MANAGED_BLOCK_START.to_owned(),
        MANAGED_BLOCK_END.to_owned(),
        "x".repeat(MAX_INSTRUCTIONS_BYTES + 1),
    ] {
        assert!(save_agent_instructions(dir.path(), &bad).is_err());
    }
    assert!(!dir.path().join(AGENTS_FILE).exists());
    assert!(!dir.path().join(CLAUDE_FILE).exists());
}

#[test]
fn malformed_markers_in_the_file_refuse_the_save() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(
        dir.path().join(AGENTS_FILE),
        format!("{MANAGED_BLOCK_START}\nno end"),
    )
    .unwrap();
    assert_eq!(
        save_agent_instructions(dir.path(), "x").unwrap_err().code,
        "exec_scaffold_conflict"
    );
    assert_eq!(
        read(dir.path(), AGENTS_FILE),
        format!("{MANAGED_BLOCK_START}\nno end")
    );
}

#[test]
fn an_existing_claude_md_gets_the_import_once() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(CLAUDE_FILE), "My own rules").unwrap();
    save_agent_instructions(dir.path(), "a").unwrap();
    save_agent_instructions(dir.path(), "b").unwrap();
    assert_eq!(
        read(dir.path(), CLAUDE_FILE),
        "My own rules\n\n@AGENTS.md\n"
    );
}

#[cfg(unix)]
#[test]
fn links_are_never_followed_or_replaced() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("elsewhere.md");
    std::fs::write(&target, "keep").unwrap();
    std::os::unix::fs::symlink(&target, dir.path().join(CLAUDE_FILE)).unwrap();
    let err = save_agent_instructions(dir.path(), "Rule").unwrap_err();
    assert!(err.message.contains("CLAUDE.md"), "got: {}", err.message);
    assert!(!err.message.contains("AGENTS.md"), "got: {}", err.message);
    assert!(!dir.path().join(AGENTS_FILE).exists());
    assert_eq!(read(dir.path(), "elsewhere.md"), "keep");
    assert!(std::fs::symlink_metadata(dir.path().join(CLAUDE_FILE))
        .unwrap()
        .file_type()
        .is_symlink());

    std::fs::write(dir.path().join(AGENTS_FILE), "Existing.\n").unwrap();
    let err_existing = save_agent_instructions(dir.path(), "Rule").unwrap_err();
    assert!(err_existing.message.contains("CLAUDE.md"));
    assert!(!err_existing.message.contains("AGENTS.md"));
    assert_eq!(read(dir.path(), AGENTS_FILE), "Existing.\n");

    let other = tempfile::tempdir().unwrap();
    std::os::unix::fs::symlink(&target, other.path().join(AGENTS_FILE)).unwrap();
    assert_eq!(
        read_agent_instructions(other.path()).unwrap_err().code,
        "instructions_not_editable"
    );
    assert!(save_agent_instructions(other.path(), "a").is_err());
    assert_eq!(read(dir.path(), "elsewhere.md"), "keep");
}

#[test]
fn optimistic_concurrency_and_claude_import_options_are_enforced() {
    let dir = tempfile::tempdir().unwrap();
    let pinned = PinnedFolder::open(dir.path()).unwrap();

    let created = save_agent_instructions_in(
        &pinned,
        "Style only.",
        SaveInstructionsOptions {
            expected_sha256: None,
            check_expected_sha256: true,
            write_claude_import: false,
            max_bytes: MAX_STYLE_BYTES,
        },
        &|| Ok(()),
    )
    .unwrap();
    let sha = created.sha256.clone().unwrap();
    assert!(!dir.path().join(CLAUDE_FILE).exists());

    let stale = "0".repeat(64);
    assert_eq!(
        save_agent_instructions_in(
            &pinned,
            "Stale overwrite.",
            SaveInstructionsOptions {
                expected_sha256: Some(&stale),
                check_expected_sha256: true,
                write_claude_import: false,
                max_bytes: MAX_STYLE_BYTES,
            },
            &|| Ok(()),
        )
        .unwrap_err()
        .code,
        "conflict"
    );
    assert_eq!(
        save_agent_instructions_in(
            &pinned,
            "Appeared meanwhile.",
            SaveInstructionsOptions {
                expected_sha256: None,
                check_expected_sha256: true,
                write_claude_import: false,
                max_bytes: MAX_STYLE_BYTES,
            },
            &|| Ok(()),
        )
        .unwrap_err()
        .code,
        "conflict"
    );

    let cleared = save_agent_instructions_in(
        &pinned,
        "   ",
        SaveInstructionsOptions {
            expected_sha256: Some(&sha),
            check_expected_sha256: true,
            write_claude_import: true,
            max_bytes: MAX_INSTRUCTIONS_BYTES,
        },
        &|| Ok(()),
    )
    .unwrap();
    assert_eq!(
        cleared,
        AgentInstructions {
            content: String::new(),
            exists: false,
            sha256: None,
        }
    );
    assert!(!dir.path().join(AGENTS_FILE).exists());
    assert!(!dir.path().join(CLAUDE_FILE).exists());

    assert_eq!(
        save_agent_instructions_in(
            &pinned,
            "Disappeared meanwhile.",
            SaveInstructionsOptions {
                expected_sha256: Some(&sha),
                check_expected_sha256: true,
                write_claude_import: false,
                max_bytes: MAX_STYLE_BYTES,
            },
            &|| Ok(()),
        )
        .unwrap_err()
        .code,
        "conflict"
    );
}

#[path = "agent_instructions_edge_tests.rs"]
mod agent_instructions_edge_tests;
