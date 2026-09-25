use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::JoinHandle;

use super::token;

#[derive(Clone)]
pub(super) struct Endpoint {
    pub url: String,
    pub token: String,
}

pub(super) struct ServerControl {
    pub stop: Arc<AtomicBool>,
    pub server: Arc<tiny_http::Server>,
    #[allow(dead_code)]
    pub thread: JoinHandle<()>,
}

/// App-run browser endpoint and bounded replies from the active page.
pub struct BrowserMcpState {
    token: Option<String>,
    endpoint_url: Mutex<Option<String>>,
    server: Mutex<Option<ServerControl>>,
    pending_opens: Mutex<HashMap<String, mpsc::SyncSender<String>>>,
}

impl Default for BrowserMcpState {
    fn default() -> Self {
        let token = token::mint().map_err(|error| eprintln!("[browser-mcp] {error}"));
        Self {
            token: token.ok(),
            endpoint_url: Mutex::new(None),
            server: Mutex::new(None),
            pending_opens: Mutex::new(HashMap::new()),
        }
    }
}

impl BrowserMcpState {
    pub(super) fn endpoint(&self) -> Option<Endpoint> {
        let url = self.endpoint_url.lock().ok()?.clone()?;
        Some(Endpoint {
            url,
            token: self.token.clone()?,
        })
    }

    pub(super) fn token(&self) -> Option<&str> {
        self.token.as_deref()
    }

    pub(super) fn begin_open(&self, request_id: String) -> Result<mpsc::Receiver<String>, String> {
        let (sender, receiver) = mpsc::sync_channel(1);
        let mut pending = self
            .pending_opens
            .lock()
            .map_err(|_| "browser access is unavailable")?;
        if pending.len() >= 8 {
            return Err("the browser is busy opening another tab".to_owned());
        }
        pending.insert(request_id, sender);
        Ok(receiver)
    }

    pub(super) fn acknowledge_open(&self, request_id: &str, label: String) -> Result<(), String> {
        let sender = self
            .pending_opens
            .lock()
            .map_err(|_| "browser access is unavailable")?
            .remove(request_id)
            .ok_or_else(|| "the browser open request has expired".to_owned())?;
        sender
            .send(label)
            .map_err(|_| "the browser open request has expired".to_owned())
    }

    pub(super) fn cancel_open(&self, request_id: &str) {
        if let Ok(mut pending) = self.pending_opens.lock() {
            pending.remove(request_id);
        }
    }

    pub(super) fn publish(&self, url: String, control: ServerControl) -> Result<(), String> {
        let mut server = self
            .server
            .lock()
            .map_err(|_| "browser access is unavailable")?;
        if server.is_some() {
            return Err("browser access is already running".to_owned());
        }
        *self
            .endpoint_url
            .lock()
            .map_err(|_| "browser access is unavailable")? = Some(url);
        *server = Some(control);
        Ok(())
    }

    pub fn shutdown(&self) {
        let Ok(server) = self.server.lock() else {
            return;
        };
        if let Some(control) = server.as_ref() {
            control.stop.store(true, Ordering::Release);
            control.server.unblock();
        }
    }
}
