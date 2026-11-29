//! Console state readback and localhost port / tab control actions for `BrowserManager`.

use std::fs;

use base64::Engine;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::state::retire_tabs;
use super::BrowserManager;
use crate::remote_tools::CallerScope;

impl BrowserManager {
    pub fn allow_localhost_port(
        &self,
        scope: &CallerScope,
        port: u16,
        allow: bool,
    ) -> Result<Value, ServiceError> {
        if port < 1024 || port == 22 {
            return Err(ServiceError::new(
                "invalid_request",
                "Port must be an unprivileged dev-server port (>= 1024).",
                false,
            ));
        }
        self.grants.set(scope, port, allow);
        if !allow {
            let revoked = self
                .state
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .take_revoked_tabs(scope, &self.grants);
            retire_tabs(revoked);
        }
        Ok(json!({ "allowedLocalhostPorts": self.grants.effective(scope) }))
    }

    pub fn state_for_scope(
        &self,
        scope: &CallerScope,
        tab_filter: Option<u32>,
        include_screenshot: bool,
    ) -> Value {
        let state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let ports = self.grants.effective(scope);
        let Some(sess) = state.sessions.get(scope.artifact_key()) else {
            return json!({
                "tabs": [],
                "activeTab": null,
                "allowedLocalhostPorts": ports,
                "consoleMessages": [],
                "networkRequests": [],
            });
        };
        let chosen = tab_filter.or(sess.active_tab);
        let tabs: Vec<Value> = sess
            .tabs
            .values()
            .map(|t| {
                json!({
                    "tab": t.number,
                    "resourceId": t.resource_id,
                    "url": t.url,
                    "title": t.title,
                })
            })
            .collect();
        let (console_msgs, net_reqs, shot_b64) = match chosen.and_then(|n| sess.tabs.get(&n)) {
            Some(t) => {
                let c: Vec<Value> = t
                    .driver
                    .as_ref()
                    .map(|d| d.console_logs.iter().cloned().collect())
                    .unwrap_or_default();
                let n: Vec<Value> = t
                    .driver
                    .as_ref()
                    .map(|d| d.network_logs.iter().cloned().collect())
                    .unwrap_or_default();
                let img = include_screenshot
                    .then(|| {
                        fs::read(&t.screenshot_path)
                            .ok()
                            .map(|b| base64::engine::general_purpose::STANDARD.encode(b))
                    })
                    .flatten();
                (c, n, img)
            }
            None => (Vec::new(), Vec::new(), None),
        };
        json!({
            "tabs": tabs,
            "activeTab": chosen,
            "allowedLocalhostPorts": ports,
            "consoleMessages": console_msgs,
            "networkRequests": net_reqs,
            "screenshotBase64": shot_b64,
        })
    }

    pub fn action_for_scope(
        &self,
        scope: &CallerScope,
        action: &str,
        args: &Value,
    ) -> Result<Value, ServiceError> {
        let tab_arg = || {
            args.get("tab")
                .and_then(Value::as_u64)
                .and_then(|v| u32::try_from(v).ok())
                .ok_or_else(|| ServiceError::new("invalid_request", "Provide 'tab'.", false))
        };
        match action {
            "browser_allow_localhost_port" | "browser_revoke_localhost_port" => {
                let port = args
                    .get("port")
                    .and_then(Value::as_u64)
                    .and_then(|v| u16::try_from(v).ok())
                    .ok_or_else(|| {
                        ServiceError::new("invalid_request", "Provide a valid 'port'.", false)
                    })?;
                self.allow_localhost_port(scope, port, action == "browser_allow_localhost_port")
            }
            "browser_activate_tab" => {
                let tab = tab_arg()?;
                let mut state = self.state.lock().unwrap_or_else(|p| p.into_inner());
                let sess = state
                    .sessions
                    .get_mut(scope.artifact_key())
                    .ok_or_else(|| {
                        ServiceError::new("not_found", "No open browser tabs.", false)
                    })?;
                if !sess.tabs.contains_key(&tab) {
                    return Err(ServiceError::new(
                        "not_found",
                        "Browser tab not found.",
                        false,
                    ));
                }
                sess.active_tab = Some(tab);
                Ok(json!({ "activeTab": tab }))
            }
            "browser_close_tab" => {
                let tab = tab_arg()?;
                let mut state = self.state.lock().unwrap_or_else(|p| p.into_inner());
                if let Some(sess) = state.sessions.get_mut(scope.artifact_key()) {
                    let closed = sess.tabs.remove(&tab);
                    if sess.active_tab == Some(tab) {
                        sess.active_tab = sess.tabs.keys().next().copied();
                    }
                    retire_tabs(closed.into_iter().collect());
                }
                Ok(json!({ "closed": tab }))
            }
            _ => Err(ServiceError::new(
                "invalid_request",
                "Unsupported browser remote action.",
                false,
            )),
        }
    }
}
