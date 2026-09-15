use super::*;

#[test]
fn remote_head_parser_accepts_only_a_safe_origin_branch() {
    assert_eq!(
        remote_default_branch("origin/trunk\n"),
        Some("trunk".to_string())
    );
    assert_eq!(
        remote_default_branch("origin/release/2026.08\n"),
        Some("release/2026.08".to_string())
    );
    assert_eq!(remote_default_branch("upstream/main\n"), None);
    assert_eq!(remote_default_branch("origin/../unsafe\n"), None);
}

#[test]
fn branch_validation_rejects_git_revision_syntax() {
    assert!(valid_branch_name("release/2026.08"));
    assert!(!valid_branch_name("main^{commit}"));
    assert!(!valid_branch_name("--upload-pack=unsafe"));
    assert!(!valid_branch_name("topic..main"));
}

#[test]
fn repository_urls_reject_credentials_and_unsafe_names() {
    assert_eq!(
        repository_name("https://github.com/example/exec.git").unwrap(),
        "exec"
    );
    for url in [
        "https://token@github.com/example/exec.git",
        "https://user:secret@github.com/example/exec.git",
        "file:///tmp/repo",
        "https://github.com/example/..",
    ] {
        assert!(repository_name(url).is_err(), "accepted {url}");
    }
}

/// Cancelling registration of a plain folder must remove the repository Exec
/// created without touching anything the user owns.
#[tokio::test]
async fn created_repository_cleanup_removes_only_git_metadata() {
    let root = std::env::temp_dir().join(format!("exec-register-{}", uuid::Uuid::new_v4()));
    let git_dir = root.join(".git");
    std::fs::create_dir_all(git_dir.join("objects")).unwrap();
    std::fs::write(git_dir.join("HEAD"), "ref: refs/heads/main\n").unwrap();
    std::fs::write(root.join("user-notes.md"), "do not delete me").unwrap();
    std::fs::create_dir(root.join("src")).unwrap();
    std::fs::write(root.join("src/main.rs"), "fn main() {}").unwrap();

    assert!(cleanup_created_repository(&root).await);

    assert!(!git_dir.exists(), "operation-created .git must be removed");
    assert_eq!(
        std::fs::read_to_string(root.join("user-notes.md")).unwrap(),
        "do not delete me",
        "user files must never be deleted by compensation"
    );
    assert!(root.join("src/main.rs").exists());

    // Idempotent: a second pass with nothing to remove still succeeds.
    assert!(cleanup_created_repository(&root).await);

    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn gui_tool_path_includes_system_shell_and_package_manager_locations() {
    let paths = super::toolchain::developer_tool_paths();
    for required in ["/usr/bin", "/bin", "/opt/homebrew/bin", "/usr/local/bin"] {
        assert!(
            paths.contains(&PathBuf::from(required)),
            "missing {required}"
        );
    }
}

#[test]
fn repository_names_are_single_safe_path_components() {
    assert_eq!(validate_repository_name("my-app").unwrap(), "my-app");
    for name in ["", ".hidden", "../escape", "two words", "a/b"] {
        assert!(validate_repository_name(name).is_err(), "accepted {name}");
    }
}

#[test]
fn nextjs_names_reject_uppercase_before_starting_the_cli() {
    assert!(validate_template_repository_name("nextjs", "App-001-nextjs").is_err());
    assert!(validate_template_repository_name("nextjs", "app-001-nextjs").is_ok());
    assert!(validate_template_repository_name("fastapi", "App-001").is_ok());
}
