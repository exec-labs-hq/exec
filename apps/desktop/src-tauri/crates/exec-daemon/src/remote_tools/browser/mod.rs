//! Headless `browser_*` MCP provider with SSRF/metadata isolation and Console frame readback.

pub mod cdp;
mod console;
pub mod egress;
mod grants;
mod proxy;
mod state;
#[cfg(test)]
mod tests;
pub mod tools;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use exec_domain::store::Store;
use exec_mcp_hub::{Principal, Provider, ToolCall};
use exec_mcp_protocol::tool::{ErrorCode, ToolDescriptor, ToolError, ToolOutcome, ToolOutput};
use serde_json::{json, Map, Value};

use self::cdp::CdpPageHandle;
use self::egress::validate_browser_url;
use self::grants::PortGrants;
use self::proxy::BrowserProxy;
use self::state::{retire_session, retire_tabs, BrowserState};
use self::tools::{browser_descriptors, page_expression, req_str, req_tab, sanitize_key};
use super::CallerScope;

const MAX_SESSION_TABS: usize = 8;

pub(super) struct RemoteTab {
    pub number: u32,
    pub resource_id: String,
    pub url: String,
    pub title: String,
    pub screenshot_path: PathBuf,
    pub driver: Option<CdpPageHandle>,
}

#[derive(Default)]
pub(super) struct BrowserSession {
    pub owner_user_id: Option<String>,
    pub next_number: u32,
    pub active_tab: Option<u32>,
    pub scope: Option<CallerScope>,
    pub tabs: BTreeMap<u32, RemoteTab>,
}

pub struct BrowserManager {
    pub(super) storage_root: PathBuf,
    pub(super) store: Arc<Store>,
    state: Mutex<BrowserState>,
    grants: Arc<PortGrants>,
    runtime: tokio::runtime::Handle,
}

impl BrowserManager {
    pub fn new(
        storage_root: &Path,
        store: Arc<Store>,
        runtime: tokio::runtime::Handle,
    ) -> Arc<Self> {
        Arc::new(Self {
            storage_root: storage_root.to_path_buf(),
            store,
            state: Mutex::new(BrowserState::default()),
            grants: Arc::new(PortGrants::default()),
            runtime,
        })
    }

    fn execute(
        &self,
        key: &str,
        hub_session: &str,
        scope: &CallerScope,
        tool: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, ToolError> {
        let mut guard = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let state = &mut *guard;
        state.acquire(key, hub_session);
        let ports = self.grants.effective(scope);
        let sess = state.sessions.entry(key.to_owned()).or_default();
        if sess.owner_user_id.is_none() {
            sess.owner_user_id = Some(scope.user_id.clone());
        }
        if sess.scope.is_none() {
            sess.scope = Some(scope.clone());
        }
        match tool {
            "browser_open" => {
                let valid = validate_browser_url(req_str(args, "url")?, &ports)
                    .map_err(|m| ToolError::new(ErrorCode::NotAllowed, m))?;
                if sess.tabs.len() >= MAX_SESSION_TABS {
                    return Err(ToolError::new(
                        ErrorCode::Busy,
                        "Browser tab limit reached. Close a tab with browser_close first.",
                    ));
                }
                let num = sess.next_number.saturating_add(1);
                let shot_path = self
                    .storage_root
                    .join(sanitize_key(key))
                    .join(format!("tab-{num}.png"));
                let proxy = BrowserProxy::start(&self.runtime, self.grants.clone(), scope.clone())
                    .map_err(|_| {
                        ToolError::new(
                            ErrorCode::ProviderUnavailable,
                            "Could not start Browser network protection.",
                        )
                    })?;
                let (driver, title) = CdpPageHandle::open_initial(&valid.raw, &shot_path, proxy)
                    .map_err(|m| ToolError::new(ErrorCode::ProviderUnavailable, m))?;
                sess.next_number = num;
                sess.active_tab = Some(num);
                let resource_id = format!("browser:{}", uuid::Uuid::new_v4());
                sess.tabs.insert(
                    num,
                    RemoteTab {
                        number: num,
                        resource_id: resource_id.clone(),
                        url: valid.raw.clone(),
                        title,
                        screenshot_path: shot_path,
                        driver: Some(driver),
                    },
                );
                Ok(json!({ "tab": num, "url": valid.raw, "resourceId": resource_id }))
            }
            "browser_tabs" => {
                let list: Vec<Value> = sess
                    .tabs
                    .values()
                    .map(|t| json!({ "tab": t.number, "url": t.url, "title": t.title }))
                    .collect();
                Ok(json!({
                    "tabs": list,
                    "capacity": { "session": { "active": list.len(), "limit": MAX_SESSION_TABS } },
                }))
            }
            "browser_close" => {
                let num = req_tab(args)?;
                let tab = sess.tabs.remove(&num).ok_or_else(|| {
                    ToolError::new(ErrorCode::NotFound, "Browser tab is not open.")
                })?;
                retire_tabs(vec![tab]);
                if sess.active_tab == Some(num) {
                    sess.active_tab = sess.tabs.keys().next().copied();
                }
                Ok(json!({ "closed": num }))
            }
            "browser_navigate" => {
                let num = req_tab(args)?;
                let valid = validate_browser_url(req_str(args, "url")?, &ports)
                    .map_err(|m| ToolError::new(ErrorCode::NotAllowed, m))?;
                let tab = sess.tabs.get_mut(&num).ok_or_else(|| {
                    ToolError::new(ErrorCode::NotFound, "Browser tab is not open.")
                })?;
                let drv = tab.driver.as_mut().ok_or_else(|| {
                    ToolError::new(
                        ErrorCode::ProviderUnavailable,
                        "Browser session unavailable.",
                    )
                })?;
                tab.title = drv
                    .navigate(&valid.raw, &tab.screenshot_path)
                    .map_err(|m| ToolError::new(ErrorCode::ToolFailed, m))?;
                tab.url = valid.raw.clone();
                Ok(json!({ "url": valid.raw }))
            }
            _ => {
                let num = req_tab(args)?;
                let tab = sess.tabs.get_mut(&num).ok_or_else(|| {
                    ToolError::new(ErrorCode::NotFound, "Browser tab is not open.")
                })?;
                let expr = page_expression(tool, args)?;
                let drv = tab.driver.as_mut().ok_or_else(|| {
                    ToolError::new(
                        ErrorCode::ProviderUnavailable,
                        "Browser session unavailable.",
                    )
                })?;
                let out = drv
                    .eval_json(&expr)
                    .map_err(|m| ToolError::new(ErrorCode::ToolFailed, m))?;
                let _ = drv.capture_screenshot(&tab.screenshot_path);
                if let Some(err) = out.get("error").and_then(Value::as_str) {
                    return Err(ToolError::new(ErrorCode::ToolFailed, err));
                }
                Ok(out)
            }
        }
    }
}

impl Provider for BrowserManager {
    fn id(&self) -> &str {
        "remote_browser"
    }
    fn catalog(&self) -> Vec<ToolDescriptor> {
        browser_descriptors()
    }
    fn call(&self, call: ToolCall) -> ToolOutcome {
        let scope = CallerScope::from_principal(&self.store, &call.principal)?;
        let Some(args) = call.arguments.as_object() else {
            return Err(ToolError::new(
                ErrorCode::InvalidArguments,
                "Tool arguments must be an object.",
            ));
        };
        let key = match &call.principal {
            Principal::Conversation(_) => scope.artifact_key().to_owned(),
            _ => call.session.clone(),
        };
        self.execute(&key, &call.session, &scope, &call.tool, args)
            .map(ToolOutput::from)
    }
    fn session_ended(&self, session: &str) {
        let mut state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        for (key, sess) in state.release(session) {
            retire_session(&self.storage_root, &key, sess);
        }
    }
}
