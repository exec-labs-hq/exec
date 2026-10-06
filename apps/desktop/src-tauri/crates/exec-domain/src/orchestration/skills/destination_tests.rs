//! Codex reads `~/.agents/skills` as well as `~/.codex/skills`, so a copy in
//! both lists every Exec skill twice. Exec publishes only to `~/.agents`.

use std::path::PathBuf;

use crate::store::Store;

use super::publish_first_use;

struct Home(PathBuf);

impl Drop for Home {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn home() -> Home {
    let path = std::env::temp_dir().join(format!("exec-skill-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(path.join(".agents")).unwrap();
    std::fs::create_dir_all(path.join(".codex")).unwrap();
    Home(path)
}

fn recorded(store: &Store, destination: &str) -> usize {
    store
        .skill_installations()
        .unwrap()
        .iter()
        .filter(|entry| entry.destination == destination)
        .count()
}

#[test]
fn skills_are_not_published_into_the_codex_home() {
    let home = home();
    let store = Store::open_in_memory().unwrap();

    publish_first_use(&store, &home.0, 1);

    assert!(home
        .0
        .join(".agents/skills/exec-computer-use/SKILL.md")
        .is_file());
    assert!(!home.0.join(".codex/skills").exists());
    assert_eq!(recorded(&store, "codex"), 0);
}

#[test]
fn an_earlier_codex_copy_is_withdrawn_and_a_person_s_directory_is_kept() {
    let home = home();
    let store = Store::open_in_memory().unwrap();
    let earlier = home.0.join(".codex/skills/exec-worker");
    std::fs::create_dir_all(&earlier).unwrap();
    std::fs::write(earlier.join("SKILL.md"), "---\nname: exec-worker\n---\n").unwrap();
    let theirs = home.0.join(".codex/skills/exec-reviewer-guide");
    std::fs::create_dir_all(&theirs).unwrap();
    std::fs::write(theirs.join("SKILL.md"), "my own notes\n").unwrap();
    for skill in ["exec-worker", "exec-reviewer-guide"] {
        store
            .record_skill_installation("codex", skill, "installed", None, 1)
            .unwrap();
    }

    publish_first_use(&store, &home.0, 2);

    assert!(!earlier.exists());
    assert_eq!(
        std::fs::read_to_string(theirs.join("SKILL.md")).unwrap(),
        "my own notes\n"
    );
    assert_eq!(recorded(&store, "codex"), 0);
}
