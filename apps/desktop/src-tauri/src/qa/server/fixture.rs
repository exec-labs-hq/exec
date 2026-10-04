use serde_json::{json, Value};
use tauri::Manager;

use super::Session;

impl Session {
    pub(super) fn fixture(&mut self, label: Option<&str>, clear: bool) -> Result<Value, String> {
        let (label, _) = self.visible_window(label)?;
        let window = self
            .app
            .get_webview_window(&label)
            .ok_or("QA window missing")?;
        let script = if clear {
            "window.clearInterval(window.__execQaMemoryLeak?.timer); \
             window.__execQaMemoryLeak?.blocks.splice(0); \
             delete window.__execQaMemoryLeak; \
             document.getElementById('exec-qa-smoke')?.remove()"
        } else {
            include_str!("../smoke_fixture.js")
        };
        window.eval(script).map_err(|_| {
            if clear {
                "QA fixture removal failed"
            } else {
                "QA fixture injection failed"
            }
        })?;
        self.lease = None;
        Ok(json!({ "label": label }))
    }
}
