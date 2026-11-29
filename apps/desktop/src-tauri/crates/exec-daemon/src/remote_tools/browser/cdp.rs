//! Headless Chromium `--remote-debugging-pipe` page handle for remote `browser_*` tabs.

use std::collections::VecDeque;
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

use base64::Engine;
use serde_json::{json, Value};

use super::proxy::BrowserProxy;
use crate::linux_media::chromium_capture::PipeCdpClient;

const CDP_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_RING_ENTRIES: usize = 100;

pub struct CdpPageHandle {
    cdp: PipeCdpClient,
    session_id: String,
    pub console_logs: VecDeque<Value>,
    pub network_logs: VecDeque<Value>,
    proxy: BrowserProxy,
}

impl CdpPageHandle {
    pub(super) fn open_initial(
        url: &str,
        screenshot_out: &Path,
        proxy: BrowserProxy,
    ) -> Result<(Self, String), String> {
        let deadline = Instant::now() + CDP_TIMEOUT;
        let mut cdp =
            PipeCdpClient::launch(1280, 800, &proxy.chromium_args()).map_err(|e| e.message)?;
        let created = cdp
            .call(
                "Target.createTarget",
                json!({ "url": "about:blank" }),
                None,
                deadline,
                |_| {},
            )
            .map_err(|e| e.message)?;
        let tid = created
            .get("targetId")
            .and_then(Value::as_str)
            .ok_or("Missing targetId.")?
            .to_owned();
        let attached = cdp
            .call(
                "Target.attachToTarget",
                json!({ "targetId": tid, "flatten": true }),
                None,
                deadline,
                |_| {},
            )
            .map_err(|e| e.message)?;
        let session_id = attached
            .get("sessionId")
            .and_then(Value::as_str)
            .ok_or("Missing sessionId.")?
            .to_owned();
        let mut handle = Self {
            cdp,
            session_id,
            console_logs: VecDeque::new(),
            network_logs: VecDeque::new(),
            proxy,
        };
        for domain in ["Page.enable", "Runtime.enable", "Network.enable"] {
            handle.send(domain, json!({}), deadline)?;
        }
        let title = handle.navigate(url, screenshot_out)?;
        Ok((handle, title))
    }

    pub(super) fn used_revoked_port(&self, allowed: &impl Fn(u16) -> bool) -> bool {
        self.proxy.used_revoked_port(allowed)
    }

    fn record_event(&mut self, ev: &Value) {
        match ev.get("method").and_then(Value::as_str) {
            Some("Runtime.consoleAPICalled") => {
                let kind = ev
                    .pointer("/params/type")
                    .and_then(Value::as_str)
                    .unwrap_or("log");
                let text = ev
                    .pointer("/params/args/0/value")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if self.console_logs.len() >= MAX_RING_ENTRIES {
                    self.console_logs.pop_front();
                }
                self.console_logs
                    .push_back(json!({ "level": kind, "text": text }));
            }
            Some("Network.requestWillBeSent") => {
                let req_url = ev
                    .pointer("/params/request/url")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let method = ev
                    .pointer("/params/request/method")
                    .and_then(Value::as_str)
                    .unwrap_or("GET");
                if self.network_logs.len() >= MAX_RING_ENTRIES {
                    self.network_logs.pop_front();
                }
                self.network_logs
                    .push_back(json!({ "method": method, "url": req_url }));
            }
            _ => {}
        }
    }

    fn send(&mut self, method: &str, params: Value, deadline: Instant) -> Result<Value, String> {
        let sid = self.session_id.clone();
        let mut events = Vec::new();
        let res = self
            .cdp
            .call(method, params, Some(&sid), deadline, |e| {
                events.push(e.clone())
            })
            .map_err(|e| e.message);
        for ev in events {
            self.record_event(&ev);
        }
        res
    }

    pub fn navigate(&mut self, url: &str, screenshot_out: &Path) -> Result<String, String> {
        let deadline = Instant::now() + CDP_TIMEOUT;
        self.send("Page.navigate", json!({ "url": url }), deadline)?;
        self.send(
            "Runtime.evaluate",
            json!({
                "expression": "new Promise(r => document.readyState === 'complete' ? r(document.title || '') : window.addEventListener('load', () => r(document.title || ''), { once: true }))",
                "awaitPromise": true,
                "returnByValue": true,
            }),
            deadline,
        )?;
        let _ = self.capture_screenshot(screenshot_out);
        let res = self.eval_json("document.title || ''")?;
        Ok(res.as_str().unwrap_or_default().to_owned())
    }

    pub fn eval_json(&mut self, expression: &str) -> Result<Value, String> {
        let deadline = Instant::now() + CDP_TIMEOUT;
        let out = self.send(
            "Runtime.evaluate",
            json!({
                "expression": expression,
                "awaitPromise": true,
                "returnByValue": true,
            }),
            deadline,
        )?;
        Ok(out.pointer("/result/value").cloned().unwrap_or(Value::Null))
    }

    pub fn capture_screenshot(&mut self, out_path: &Path) -> Result<(), String> {
        let deadline = Instant::now() + CDP_TIMEOUT;
        let shot = self.send(
            "Page.captureScreenshot",
            json!({ "format": "png" }),
            deadline,
        )?;
        let b64 = shot
            .get("data")
            .and_then(Value::as_str)
            .ok_or("Missing screenshot data.")?;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|_| "Invalid screenshot base64.")?;
        if let Some(parent) = out_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        fs::write(out_path, bytes).map_err(|_| "Could not persist browser screenshot.".to_owned())
    }
}
