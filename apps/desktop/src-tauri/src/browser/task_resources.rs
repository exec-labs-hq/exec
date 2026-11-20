//! What the Task panel lists and opens as Browser resources, from verified inputs only.
//!
//! Both functions take the daemon-verified Task (`TaskBrowserPages`, already checked against the
//! signed-in account and its lease) and native's own page ledger. A renderer label, URL or resource id
//! is only a lookup key into those, never authority. Opening never restores agent control: a live page
//! keeps whatever agent claim it already had, and a page reopened after a restart is a fresh
//! person-owned page whose agent authority is gone for good.

use exec_domain::orchestration::service::{PersonalOwner, SavedBrowserPage, TaskBrowserPages};
use serde::Serialize;
use uuid::Uuid;

use super::{AccountFence, BrowserPageOwner, BrowserState, PageUnavailable, TaskBrowserPage};

/// A Browser resource as the panel shows it. `live` has a page now; `saved` only an address.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TaskBrowserResource {
    pub resource_id: String,
    pub kind: &'static str,
    pub title: String,
    pub state: &'static str,
    pub url: String,
    /// The execution that opened the page originally. History only, never authority.
    pub source: BrowserPageOwner,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TaskBrowserList {
    pub thread_id: String,
    pub task_id: String,
    pub resources: Vec<TaskBrowserResource>,
}

/// The workspace tab to add, in the same shape as the UI's `BrowserWorkspaceTab`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BrowserTabAdmission {
    pub id: String,
    pub kind: &'static str,
    pub title: String,
    pub webview_label: String,
    pub url: String,
    pub agent_owned: bool,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TaskBrowserCreated {
    pub thread_id: String,
    pub resource_id: String,
    pub tab: BrowserTabAdmission,
}

/// Reserve a blank person tab in its own Task. No page or saved receipt exists yet.
pub(crate) fn create(
    state: &BrowserState,
    task: &TaskBrowserPages,
    fence: Option<AccountFence>,
) -> Result<TaskBrowserCreated, PageUnavailable> {
    if !task.writable {
        return Err(PageUnavailable);
    }
    let label = format!("browser-{}", Uuid::new_v4());
    let mut tab = tab_for(&label, "", false);
    tab.title = "New tab".to_owned();
    let owner = PersonalOwner {
        user_id: task.user_id.clone(),
        thread_id: task.thread_id.clone(),
        task_id: task.task_id.clone(),
        source_conversation_id: task.task_id.clone(),
        run_id: None,
        worker_id: None,
        generation: None,
    };
    state.admit_person_page(&label, &tab.id, owner, fence, true)?;
    Ok(TaskBrowserCreated {
        thread_id: task.thread_id.clone(),
        resource_id: tab.id.clone(),
        tab,
    })
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TaskBrowserOpen {
    /// Add `tab` to the workspace. The pane creates the page when the person shows it.
    #[serde(rename_all = "camelCase")]
    Opened {
        resource: Box<TaskBrowserResource>,
        tab: Box<BrowserTabAdmission>,
    },
    /// The page is gone (restart or close). `reopen_url` is the safe saved address, offered only
    /// as an explicit reopen into a fresh page, never done in the background.
    #[serde(rename_all = "camelCase")]
    Unavailable {
        resource_id: String,
        message: &'static str,
        reopen_url: Option<String>,
    },
}

fn host_title(url: &str) -> String {
    tauri::Url::parse(url)
        .ok()
        .and_then(|parsed| parsed.host_str().map(str::to_owned))
        .unwrap_or_else(|| "Browser page".to_owned())
}

fn resource(
    state: &'static str,
    resource_id: &str,
    url: &str,
    owner: BrowserPageOwner,
) -> TaskBrowserResource {
    TaskBrowserResource {
        resource_id: resource_id.to_owned(),
        kind: "browser",
        title: host_title(url),
        state,
        url: url.to_owned(),
        source: owner,
    }
}

fn saved_owner(saved: &SavedBrowserPage) -> BrowserPageOwner {
    BrowserPageOwner {
        thread_id: saved.owner.thread_id.clone(),
        task_id: saved.owner.task_id.clone(),
        source_conversation_id: saved.owner.source_conversation_id.clone(),
        run_id: saved.owner.run_id.clone(),
        worker_id: saved.owner.worker_id.clone(),
        generation: saved.owner.generation,
    }
}

fn live_resource(page: &TaskBrowserPage) -> TaskBrowserResource {
    resource("live", &page.resource_id, &page.url, page.owner.clone())
}

fn tab_for(label: &str, url: &str, agent_owned: bool) -> BrowserTabAdmission {
    BrowserTabAdmission {
        id: format!(
            "browser:{}",
            label.strip_prefix("browser-").unwrap_or(label)
        ),
        kind: "browser",
        title: host_title(url),
        webview_label: label.to_owned(),
        url: url.to_owned(),
        agent_owned,
    }
}

/// Live pages first, then saved addresses that have no live page.
pub(crate) fn list(state: &BrowserState, task: &TaskBrowserPages) -> TaskBrowserList {
    let live = state.task_pages(&task.user_id, &task.task_id);
    let mut resources: Vec<TaskBrowserResource> = live.iter().map(live_resource).collect();
    for saved in &task.pages {
        if live
            .iter()
            .all(|page| page.resource_id != saved.resource_id)
        {
            resources.push(resource(
                "saved",
                &saved.resource_id,
                &saved.url,
                saved_owner(saved),
            ));
        }
    }
    TaskBrowserList {
        thread_id: task.thread_id.clone(),
        task_id: task.task_id.clone(),
        resources,
    }
}

/// `reopen` is the person's explicit choice to put a saved address in a fresh page.
pub(crate) fn open(
    state: &BrowserState,
    task: &TaskBrowserPages,
    resource_id: &str,
    reopen: bool,
    fence: Option<AccountFence>,
) -> Result<TaskBrowserOpen, PageUnavailable> {
    if let Ok(page) = state.validate_task_page(&task.user_id, &task.task_id, resource_id) {
        let agent = state.is_agent_owned(&page.label);
        return Ok(TaskBrowserOpen::Opened {
            tab: Box::new(tab_for(&page.label, &page.url, agent)),
            resource: Box::new(live_resource(&page)),
        });
    }
    let saved = task
        .pages
        .iter()
        .find(|saved| saved.resource_id == resource_id)
        .ok_or(PageUnavailable)?;
    if let Some(label) = state.pending_person_label(&task.user_id, &task.task_id, resource_id) {
        return Ok(opened_saved(saved, &label));
    }
    if !reopen {
        return Ok(TaskBrowserOpen::Unavailable {
            resource_id: resource_id.to_owned(),
            message: "This page closed when Exec restarted. You can open its saved address again.",
            reopen_url: Some(saved.url.clone()),
        });
    }
    let label = format!("browser-{}", Uuid::new_v4());
    let history = PersonalOwner {
        user_id: task.user_id.clone(),
        thread_id: saved.owner.thread_id.clone(),
        task_id: saved.owner.task_id.clone(),
        source_conversation_id: saved.owner.source_conversation_id.clone(),
        run_id: saved.owner.run_id.clone(),
        worker_id: saved.owner.worker_id.clone(),
        generation: saved.owner.generation,
    };
    state.admit_person_page(&label, resource_id, history, fence, false)?;
    Ok(opened_saved(saved, &label))
}

fn opened_saved(saved: &SavedBrowserPage, label: &str) -> TaskBrowserOpen {
    TaskBrowserOpen::Opened {
        resource: Box::new(resource(
            "saved",
            &saved.resource_id,
            &saved.url,
            saved_owner(saved),
        )),
        tab: Box::new(tab_for(label, &saved.url, false)),
    }
}

#[cfg(test)]
#[path = "task_resources_tests.rs"]
mod tests;
