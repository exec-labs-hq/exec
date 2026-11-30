use super::*;

#[test]
fn fenced_exec_markers_read_and_save_without_scaffold_conflict() {
    let dir = tempfile::tempdir().unwrap();
    let example = format!("Marker docs:\n\n```md\n{MANAGED_BLOCK_START}\n```");
    std::fs::write(dir.path().join(AGENTS_FILE), format!("{example}\n")).unwrap();
    assert_eq!(
        read_agent_instructions(dir.path()).unwrap(),
        AgentInstructions {
            content: example.clone(),
            exists: true,
            sha256: Some(sha256_hex(format!("{example}\n").as_bytes())),
        }
    );

    let block = format!("{MANAGED_BLOCK_START}\nExec\n{MANAGED_BLOCK_END}");
    std::fs::write(
        dir.path().join(AGENTS_FILE),
        format!("{example}\n\n{block}\n"),
    )
    .unwrap();
    assert_eq!(
        read_agent_instructions(dir.path()).unwrap().content,
        example
    );

    let updated =
        format!("Updated docs:\n\n```markdown\n{MANAGED_BLOCK_START}\n{MANAGED_BLOCK_END}\n```");
    let saved = save_agent_instructions(dir.path(), &updated).unwrap();
    assert_eq!(saved.content, updated);
    assert_eq!(
        read(dir.path(), AGENTS_FILE),
        format!("{updated}\n\n{block}\n")
    );
}

#[test]
fn text_after_the_managed_block_stays_after_the_end_marker_on_save() {
    let dir = tempfile::tempdir().unwrap();
    let block = format!("{MANAGED_BLOCK_START}\nExec\n{MANAGED_BLOCK_END}");
    std::fs::write(
        dir.path().join(AGENTS_FILE),
        format!("{block}\n\nKeep me below.\n"),
    )
    .unwrap();
    assert_eq!(
        read_agent_instructions(dir.path()).unwrap().content,
        "Keep me below."
    );

    save_agent_instructions(dir.path(), "Updated below.").unwrap();
    let saved = read(dir.path(), AGENTS_FILE);
    let end_pos = saved.find(MANAGED_BLOCK_END).unwrap();
    let text_pos = saved.find("Updated below.").unwrap();
    assert!(
        text_pos > end_pos,
        "expected text after managed block, got: {saved:?}"
    );
    assert_eq!(saved, format!("{block}\n\nUpdated below.\n"));
}

#[test]
fn crlf_agents_md_preserves_crlf_line_endings_on_save() {
    let dir = tempfile::tempdir().unwrap();
    let initial = format!("Old.\r\n\r\n{MANAGED_BLOCK_START}\r\nExec\r\n{MANAGED_BLOCK_END}\r\n");
    std::fs::write(dir.path().join(AGENTS_FILE), initial).unwrap();

    save_agent_instructions(dir.path(), "New.\nLine 2").unwrap();
    let raw = read(dir.path(), AGENTS_FILE);
    assert!(raw.contains("\r\n"));
    assert!(
        !raw.replace("\r\n", "").contains('\n'),
        "found bare LF in CRLF file: {raw:?}"
    );
    assert_eq!(
        raw,
        format!("New.\r\nLine 2\r\n\r\n{MANAGED_BLOCK_START}\r\nExec\r\n{MANAGED_BLOCK_END}\r\n")
    );
}

#[test]
fn blank_save_without_agents_md_writes_nothing_and_empty_claude_md_has_no_leading_newline() {
    let empty_dir = tempfile::tempdir().unwrap();
    let saved = save_agent_instructions(empty_dir.path(), "   ").unwrap();
    assert_eq!(
        saved,
        AgentInstructions {
            content: String::new(),
            exists: false,
            sha256: None,
        }
    );
    assert!(!empty_dir.path().join(AGENTS_FILE).exists());
    assert!(!empty_dir.path().join(CLAUDE_FILE).exists());

    let zero_claude = tempfile::tempdir().unwrap();
    std::fs::write(zero_claude.path().join(CLAUDE_FILE), "").unwrap();
    save_agent_instructions(zero_claude.path(), "Rule").unwrap();
    assert_eq!(read(zero_claude.path(), CLAUDE_FILE), "@AGENTS.md\n");
}

#[test]
fn binary_claude_md_is_rejected_before_writing_agents_md_with_accurate_filename() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(CLAUDE_FILE), b"\0\x80").unwrap();
    let err = save_agent_instructions(dir.path(), "Rule").unwrap_err();
    assert!(err.message.contains("CLAUDE.md"), "got: {}", err.message);
    assert!(!err.message.contains("AGENTS.md"), "got: {}", err.message);
    assert!(!dir.path().join(AGENTS_FILE).exists());

    let existing = tempfile::tempdir().unwrap();
    std::fs::write(existing.path().join(AGENTS_FILE), "Untouched.\n").unwrap();
    std::fs::write(existing.path().join(CLAUDE_FILE), b"\0\x80").unwrap();
    let err_existing = save_agent_instructions(existing.path(), "Rule").unwrap_err();
    assert!(err_existing.message.contains("CLAUDE.md"));
    assert!(!err_existing.message.contains("AGENTS.md"));
    assert_eq!(read(existing.path(), AGENTS_FILE), "Untouched.\n");
}

#[test]
fn claude_md_recognizes_dot_slash_import_and_ignores_fenced_import_examples() {
    let dot_slash = tempfile::tempdir().unwrap();
    std::fs::write(dot_slash.path().join(CLAUDE_FILE), "@./AGENTS.md\n").unwrap();
    save_agent_instructions(dot_slash.path(), "Rule").unwrap();
    assert_eq!(read(dot_slash.path(), CLAUDE_FILE), "@./AGENTS.md\n");

    let fenced = tempfile::tempdir().unwrap();
    std::fs::write(fenced.path().join(CLAUDE_FILE), "```md\n@AGENTS.md\n```\n").unwrap();
    save_agent_instructions(fenced.path(), "Rule").unwrap();
    assert_eq!(
        read(fenced.path(), CLAUDE_FILE),
        "```md\n@AGENTS.md\n```\n\n@AGENTS.md\n"
    );
}

#[cfg(unix)]
#[test]
fn named_pipe_agents_md_fails_immediately_without_blocking() {
    let dir = tempfile::tempdir().unwrap();
    let fifo_path = dir.path().join(AGENTS_FILE);
    let c_fifo = std::ffi::CString::new(fifo_path.to_str().unwrap()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(c_fifo.as_ptr(), 0o600) }, 0);

    let folder = dir.path().to_path_buf();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(read_agent_instructions(&folder));
    });
    let err = rx
        .recv_timeout(std::time::Duration::from_millis(500))
        .expect("read_agent_instructions blocked on FIFO")
        .unwrap_err();
    assert_eq!(err.code, "instructions_not_editable");

    let claude_dir = tempfile::tempdir().unwrap();
    let claude_fifo = claude_dir.path().join(CLAUDE_FILE);
    let c_claude = std::ffi::CString::new(claude_fifo.to_str().unwrap()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(c_claude.as_ptr(), 0o600) }, 0);
    let claude_folder = claude_dir.path().to_path_buf();
    let (save_tx, save_rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = save_tx.send(save_agent_instructions(&claude_folder, "Rule"));
    });
    let save_err = save_rx
        .recv_timeout(std::time::Duration::from_millis(500))
        .expect("save_agent_instructions blocked on CLAUDE.md FIFO")
        .unwrap_err();
    assert!(save_err.message.contains("CLAUDE.md"));
    assert!(!claude_dir.path().join(AGENTS_FILE).exists());
}

#[test]
fn bounded_style_reads_oversized_files_safely_at_utf8_boundaries() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(
        read_bounded_style_instructions(&dir.path().join("missing"), MAX_STYLE_BYTES).unwrap(),
        None
    );
    assert_eq!(
        read_bounded_style_instructions(dir.path(), MAX_STYLE_BYTES).unwrap(),
        None
    );

    let block = format!("{MANAGED_BLOCK_START}\nExec\n{MANAGED_BLOCK_END}\n\n");
    let repeated = "\u{1f3a8}".repeat(40_000);
    std::fs::write(dir.path().join(AGENTS_FILE), format!("{block}{repeated}")).unwrap();
    let bounded = read_bounded_style_instructions(dir.path(), MAX_STYLE_BYTES)
        .unwrap()
        .expect("oversized style prefix is returned");
    assert!(bounded.truncated);
    assert!(!bounded.content.contains(MANAGED_BLOCK_START));
    assert!(bounded.content.starts_with('\u{1f3a8}'));
}
