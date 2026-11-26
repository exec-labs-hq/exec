//! Create an ordinary Markdown resource in one verified personal Task folder.
use std::path::Path;

use super::personal_open::{not_found, read_only};
use super::personal_open_types::{PersonalAccess, PersonalResourceOpened};
use super::personal_open_view::{file_admission, item};
use super::personal_resources::{
    file_id, file_version, resolves_file, PersonalResourceCandidate, PersonalResourceTarget,
};
use super::TaskService;
use crate::fs::create_markdown_file_in_worktree;
use crate::reliability::ServiceError;
use crate::store::orchestration::{PersonalResource, PersonalResourceKind, PersonalResourceState};
use crate::store::Store;

const DEFAULT_NAME_ATTEMPTS: usize = 50;

fn names() -> impl Iterator<Item = String> {
    std::iter::once("Untitled.md".to_owned())
        .chain((2..=DEFAULT_NAME_ATTEMPTS).map(|number| format!("Untitled {number}.md")))
}

fn descriptor(folder: &Path, thread: &str, name: &str) -> PersonalResource {
    PersonalResource {
        resource_id: file_id(thread, name),
        kind: PersonalResourceKind::Document,
        surface: None,
        title: name.to_owned(),
        version: file_version(folder, name),
        state: PersonalResourceState::Saved,
    }
}

/// Newly authored default names can be resolved by id even when the ordinary inventory is full.
/// The id binds the exact thread and the lookup checks the same no-follow file policy as inventory.
pub(super) fn known_document(
    folder: &Path,
    thread: &str,
    id: &str,
) -> Option<PersonalResourceCandidate> {
    if !id.starts_with("file_") {
        return None;
    }
    let name = names().find(|name| file_id(thread, name) == id)?;
    if !resolves_file(folder, &name) {
        return None;
    }
    Some(PersonalResourceCandidate {
        descriptor: descriptor(folder, thread, &name),
        target: PersonalResourceTarget::File { relative: name },
    })
}

impl TaskService {
    pub fn create_personal_markdown(
        &self,
        store: &Store,
        user: &str,
        thread: &str,
        check_account: impl Fn() -> Result<(), ServiceError>,
    ) -> Result<PersonalResourceOpened, ServiceError> {
        let scope = self.personal_scope(store, user, thread)?;
        if scope.access != PersonalAccess::Edit {
            return Err(read_only());
        }
        let recheck = || {
            let latest = self.personal_scope(store, user, thread)?;
            if latest.folder != scope.folder {
                return Err(not_found());
            }
            if latest.access != PersonalAccess::Edit {
                return Err(read_only());
            }
            check_account()
        };
        for name in names() {
            recheck()?;
            match create_markdown_file_in_worktree(&scope.folder, &name, "") {
                Ok(_) => {
                    let admission = file_admission(&scope, &name)?;
                    let item = item(&descriptor(&scope.folder, thread, &name), None);
                    recheck()?;
                    return Ok(PersonalResourceOpened {
                        thread_id: thread.to_owned(),
                        access: PersonalAccess::Edit,
                        item,
                        admission,
                    });
                }
                Err(error) if error.code == "name_taken" => continue,
                Err(error) => return Err(error),
            }
        }
        Err(ServiceError::new(
            "name_taken",
            "Rename an existing untitled Markdown file before creating another.",
            false,
        ))
    }
}
