//! Directory durability shared by artifact file, snapshot, and folder publication.
use std::path::Path;

pub(crate) fn sync_directory(parent: &Path) {
    exec_domain::fs::sync_parent_directory(parent);
    #[cfg(test)]
    SYNCHRONIZED.with(|paths| paths.borrow_mut().push(parent.to_path_buf()));
}

#[cfg(test)]
thread_local! {
    static SYNCHRONIZED: std::cell::RefCell<Vec<std::path::PathBuf>> = const {
        std::cell::RefCell::new(Vec::new())
    };
}

#[cfg(test)]
pub(crate) fn take_synchronized() -> Vec<std::path::PathBuf> {
    SYNCHRONIZED.with(|paths| std::mem::take(&mut *paths.borrow_mut()))
}
