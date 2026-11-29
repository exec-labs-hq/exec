//! Headless remote MCP providers and creative runtime state for `execd`.

pub mod artifacts;
pub mod browser;
pub mod canvas_editor;
pub mod computer;
pub mod custom_mcp;
pub mod scope;

#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_tools;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use exec_domain::event_sink::EventSink;
use exec_domain::paths::PrivateRoots;
use exec_domain::reliability::ServiceError;
use exec_domain::store::Store;
use exec_domain::SystemClock;
use exec_mcp_hub::{Provider, Registry};
use serde_json::{json, Value};

pub use browser::egress as browser_cdp;
pub use scope::CallerScope;

pub fn headless_tools_enabled() -> bool {
    cfg!(target_os = "linux") || std::env::var("EXEC_HEADLESS_TOOLS").ok().as_deref() == Some("1")
}

pub struct RemoteToolManager {
    data_root: PathBuf,
    private_roots: PrivateRoots,
    store: Arc<Store>,
    pub browser: Arc<browser::BrowserManager>,
    pub artifacts: Arc<artifacts::ArtifactManager>,
    pub studio: Arc<canvas_editor::CanvasEditorManager>,
    pub computer: Arc<computer::ComputerManager>,
    pub custom_mcp: Arc<custom_mcp::CustomMcpGate>,
}

impl std::fmt::Debug for RemoteToolManager {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RemoteToolManager")
            .field("data_root", &self.data_root)
            .finish()
    }
}

impl RemoteToolManager {
    pub fn new(
        data_root: &Path,
        store: Arc<Store>,
        clock: Arc<SystemClock>,
        events: Arc<dyn EventSink>,
        runtime: tokio::runtime::Handle,
    ) -> Arc<Self> {
        let private_roots = PrivateRoots::from_app_data(data_root);
        let remote_dir = data_root.join("remote-tools");
        Arc::new(Self {
            data_root: data_root.to_path_buf(),
            browser: browser::BrowserManager::new(
                &remote_dir.join("browser"),
                store.clone(),
                runtime.clone(),
            ),
            artifacts: artifacts::ArtifactManager::new(
                private_roots.conversations.clone(),
                store.clone(),
                events.clone(),
            ),
            studio: canvas_editor::CanvasEditorManager::new(
                &remote_dir.join("studio"),
                store.clone(),
                events,
            ),
            computer: computer::ComputerManager::new(&remote_dir.join("computer")),
            custom_mcp: custom_mcp::CustomMcpGate::new(store.clone(), clock, runtime),
            private_roots,
            store,
        })
    }

    pub fn data_root(&self) -> &Path {
        &self.data_root
    }

    pub fn private_roots(&self) -> &PrivateRoots {
        &self.private_roots
    }

    pub fn register_providers(self: &Arc<Self>, registry: &Registry) -> Result<(), String> {
        if headless_tools_enabled() {
            self.register_headless_providers(registry)?;
        }
        Ok(())
    }

    pub fn register_headless_providers(&self, registry: &Registry) -> Result<(), String> {
        registry.register(self.browser.clone() as Arc<dyn Provider>)?;
        registry.register(self.artifacts.clone() as Arc<dyn Provider>)?;
        registry.register(self.studio.clone() as Arc<dyn Provider>)?;
        registry.register(self.computer.clone() as Arc<dyn Provider>)?;
        Ok(())
    }

    pub fn resolve_owner_scope(
        &self,
        user_id: &str,
        conversation_id: Option<&str>,
        thread_id: Option<&str>,
        project_id: Option<&str>,
    ) -> Result<CallerScope, ServiceError> {
        scope::resolve_owner_scope(&self.store, user_id, conversation_id, thread_id, project_id)
    }

    pub fn verify_loop_owner(&self, user_id: &str, loop_id: &str) -> Result<(), ServiceError> {
        scope::verify_loop_owner(&self.store, user_id, loop_id)
    }

    pub fn summary_banner(&self) -> Value {
        use crate::linux_media::resolve_bin;
        use exec_domain::loops::settings::DEFAULT_SANDBOX_PROFILE;
        let comp = self.computer.public_state(false);
        let browser_ready = resolve_bin(
            "EXEC_CHROMIUM_BIN",
            &[
                "chromium",
                "chromium-browser",
                "google-chrome",
                "google-chrome-stable",
            ],
        )
        .is_ok();
        let media_ready = resolve_bin("EXEC_FFMPEG_BIN", &["ffmpeg"]).is_ok()
            && resolve_bin("EXEC_FFPROBE_BIN", &["ffprobe"]).is_ok();
        let comp_err = computer::prerequisite_error();
        let sandbox_check = crate::sandbox::preflight::verify(DEFAULT_SANDBOX_PROFILE);
        json!({
            "headlessToolsActive": headless_tools_enabled(),
            "sandboxAvailable": sandbox_check.is_ok(),
            "sandboxUnavailableReason": sandbox_check.err().map(|e| e.to_string()),
            "sandboxProfile": DEFAULT_SANDBOX_PROFILE,
            "browserReady": browser_ready,
            "browserUnavailableReason": (!browser_ready).then_some("Headless Chromium is not installed on this host."),
            "studioReady": headless_tools_enabled(),
            "mediaReady": media_ready,
            "mediaUnavailableReason": (!media_ready).then_some("ffmpeg and ffprobe are not installed on this host."),
            "computerUseReady": comp_err.is_none(),
            "computerUseUnavailableReason": comp_err,
            "computerUseOptIn": comp["optInEnabled"].as_bool().unwrap_or(false),
            "computer": comp,
        })
    }
}
