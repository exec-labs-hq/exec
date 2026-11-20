//! Which Personal work item owns a page an agent opened, captured at open time.
//!
//! The owner is the daemon-verified identity of the executing call (`mcp_effect::authorize`), never
//! the visible chat, a label, or a URL the renderer supplies. It is metadata only: it never grants
//! tools, and a page may stay with the person after its agent session ends. Owners live only as
//! long as the live native page, so a restart leaves no stale claim. Stable logical resource id:
//! `browser:<uuid>`, minted when the agent opened the page. A page the person reopens after a
//! restart gets a fresh label but keeps that id.

use exec_domain::orchestration::service::PersonalOwner;
use serde::Serialize;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use super::access::AccountFence;
use super::BrowserState;

/// The safe, renderer-visible part of a captured owner: identifiers only, no account, grant or session.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BrowserPageOwner {
    pub thread_id: String,
    pub task_id: String,
    pub source_conversation_id: String,
    pub run_id: Option<String>,
    pub worker_id: Option<String>,
    pub generation: Option<i64>,
}

impl From<&PersonalOwner> for BrowserPageOwner {
    fn from(owner: &PersonalOwner) -> Self {
        Self {
            thread_id: owner.thread_id.clone(),
            task_id: owner.task_id.clone(),
            source_conversation_id: owner.source_conversation_id.clone(),
            run_id: owner.run_id.clone(),
            worker_id: owner.worker_id.clone(),
            generation: owner.generation,
        }
    }
}

/// What native knows about one page's Task: the verified owner, its stable logical resource id,
/// and whether the person (not an agent) opened it fresh after the original page was gone.
#[derive(Debug, Clone)]
pub(super) struct OwnedPage {
    owner: PersonalOwner,
    resource_id: String,
    person: bool,
    session_tab: bool,
    admitted: Instant,
    pub(super) fence: Option<AccountFence>,
}

/// Unclaimed saved-page admissions expire, while explicit blank tabs wait for first navigation.
const MAX_PENDING_ADMISSIONS: usize = 16;
const PENDING_ADMISSION_TTL: Duration = Duration::from_secs(120);

/// One live page owned by a Personal Task, as the resource viewer may list or open it.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TaskBrowserPage {
    /// The stable logical `browser:<uuid>`. A reopened page keeps it under a fresh label.
    pub resource_id: String,
    pub label: String,
    pub url: String,
    pub owner: BrowserPageOwner,
    /// True for a page the person reopened. It never carries agent control.
    pub person_owned: bool,
}

/// Why a Task page cannot be opened. The wording never says which condition failed.
#[derive(Debug, PartialEq, Eq)]
pub struct PageUnavailable;

impl BrowserState {
    /// Record the verified owner before the page becomes visible to any snapshot.
    pub(crate) fn capture_owner(
        &self,
        label: &str,
        owner: PersonalOwner,
        fence: Option<AccountFence>,
    ) {
        let resource_id = format!(
            "browser:{}",
            label.strip_prefix("browser-").unwrap_or(label)
        );
        self.insert_owned(
            label,
            OwnedPage {
                owner,
                resource_id,
                person: false,
                session_tab: false,
                admitted: Instant::now(),
                fence,
            },
        );
    }

    /// Admit a fresh person-owned page for `resource_id`, to be created by the pane the person opens.
    /// It carries only the original owner as history, and no agent claim.
    pub(crate) fn admit_person_page(
        &self,
        label: &str,
        resource_id: &str,
        owner: PersonalOwner,
        fence: Option<AccountFence>,
        session_tab: bool,
    ) -> Result<(), PageUnavailable> {
        let Ok(tabs) = self.tabs.lock() else {
            return Err(PageUnavailable);
        };
        let Ok(mut owners) = self.owners.lock() else {
            return Err(PageUnavailable);
        };
        let pending = |label: &str, page: &OwnedPage| page.person && !tabs.contains_key(label);
        owners.retain(|label, page| !pending(label, page) || page.pending_is_live());
        if owners
            .iter()
            .filter(|(label, page)| pending(label, page))
            .count()
            >= MAX_PENDING_ADMISSIONS
        {
            return Err(PageUnavailable);
        }
        owners.insert(
            label.to_owned(),
            OwnedPage {
                owner,
                resource_id: resource_id.to_owned(),
                person: true,
                session_tab,
                admitted: Instant::now(),
                fence,
            },
        );
        Ok(())
    }

    fn insert_owned(&self, label: &str, page: OwnedPage) {
        if let Ok(mut owners) = self.owners.lock() {
            owners.insert(label.to_owned(), page);
        }
    }

    pub(crate) fn forget_owner(&self, label: &str) {
        if let Ok(mut owners) = self.owners.lock() {
            owners.remove(label);
        }
    }

    pub(crate) fn owner_of(&self, label: &str) -> Option<PersonalOwner> {
        self.owners
            .lock()
            .ok()?
            .get(label)
            .map(|page| page.owner.clone())
    }

    /// Live pages captured for `task_id` and owned by `user_id`. A page of any other account or Task
    /// is absent, not merely filtered later.
    pub fn task_pages(&self, user_id: &str, task_id: &str) -> Vec<TaskBrowserPage> {
        let Ok(tabs) = self.tabs.lock() else {
            return Vec::new();
        };
        let Ok(owners) = self.owners.lock() else {
            return Vec::new();
        };
        let mut pages: Vec<TaskBrowserPage> = owners
            .iter()
            .filter(|(_, page)| {
                page.owner.user_id == user_id
                    && page.owner.task_id == task_id
                    && page.fence.as_ref().is_none_or(AccountFence::live)
            })
            .filter_map(|(label, page)| {
                let nav = tabs.get(label)?;
                Some(TaskBrowserPage {
                    resource_id: page.resource_id.clone(),
                    label: label.clone(),
                    url: safe_address(nav.current().unwrap_or("about:blank")).unwrap_or_default(),
                    owner: (&page.owner).into(),
                    person_owned: page.person,
                })
            })
            .collect();
        pages.sort_by(|left, right| left.resource_id.cmp(&right.resource_id));
        pages
    }

    /// Whether `label` is a person page native admitted that its pane has not created yet.
    pub(crate) fn has_pending_person_page(&self, label: &str) -> bool {
        let (Ok(tabs), Ok(owners)) = (self.tabs.lock(), self.owners.lock()) else {
            return false;
        };
        !tabs.contains_key(label) && owners.get(label).is_some_and(OwnedPage::pending_is_live)
    }

    /// Retire a reservation when its tab goes away before navigating anywhere.
    pub(super) fn cancel_pending_person_page(&self, label: &str) {
        if let (Ok(tabs), Ok(mut owners)) = (self.tabs.lock(), self.owners.lock()) {
            if !tabs.contains_key(label) && owners.get(label).is_some_and(|page| page.person) {
                owners.remove(label);
            }
        }
    }

    /// Drop old Console reservations and reject in-flight admissions issued under the old UI.
    pub(super) fn forget_console_admissions(&self) {
        self.console_epoch.fetch_add(1, Ordering::AcqRel);
        if let (Ok(tabs), Ok(mut owners)) = (self.tabs.lock(), self.owners.lock()) {
            owners.retain(|label, page| !page.person || tabs.contains_key(label));
        }
    }

    /// The label of a person page admitted for `resource_id` that its pane has not created yet.
    pub(crate) fn pending_person_label(
        &self,
        user_id: &str,
        task_id: &str,
        resource_id: &str,
    ) -> Option<String> {
        let tabs = self.tabs.lock().ok()?;
        let owners = self.owners.lock().ok()?;
        owners
            .iter()
            .find(|(label, page)| {
                page.pending_is_live()
                    && page.resource_id == resource_id
                    && page.owner.user_id == user_id
                    && page.owner.task_id == task_id
                    && !tabs.contains_key(*label)
            })
            .map(|(label, _)| label.clone())
    }

    /// Admit opening `resource_id` for `task_id` only when native captured exactly that owner for
    /// this account and the page is still alive. Pages that survived their agent session stay
    /// openable; agent authority is never restored by opening.
    pub fn validate_task_page(
        &self,
        user_id: &str,
        task_id: &str,
        resource_id: &str,
    ) -> Result<TaskBrowserPage, PageUnavailable> {
        self.task_pages(user_id, task_id)
            .into_iter()
            .find(|page| page.resource_id == resource_id)
            .ok_or(PageUnavailable)
    }

    /// Whether a page may be shown to `account`: a project page has no owner, a Task page only its owner's account.
    pub(super) fn visible_to(&self, label: &str, account: Option<&str>) -> bool {
        match self.owner_of(label) {
            None => true,
            Some(owner) => account == Some(owner.user_id.as_str()),
        }
    }
}

impl OwnedPage {
    fn pending_is_live(&self) -> bool {
        self.person
            && (self.session_tab || self.admitted.elapsed() < PENDING_ADMISSION_TTL)
            && self.fence.as_ref().is_none_or(AccountFence::live)
    }
}

/// A plain http(s) address without credentials, or nothing. Live pages may navigate anywhere, so
/// every address a descriptor shows passes this first.
fn safe_address(raw: &str) -> Option<String> {
    exec_domain::orchestration::service::safe_address(raw)
}

#[cfg(test)]
#[path = "owner_tests.rs"]
mod tests;
