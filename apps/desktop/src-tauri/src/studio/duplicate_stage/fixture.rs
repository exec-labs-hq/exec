use super::*;

pub(super) struct Fixture {
    pub(super) root: PathBuf,
    pub(super) grant: Grant,
}

impl Fixture {
    pub(super) fn new() -> Self {
        let root = std::env::temp_dir().join(format!("exec-studio-stage-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let grant = Grant {
            read_only: false,
            thread_id: "thread".to_owned(),
            actor: "person:test".to_owned(),
            local_epoch: 1,
            account_epoch: 1,
            worktree: root.clone(),
            roots: vec![root.to_string_lossy().into_owned()],
        };
        Self { root, grant }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}
