//! Keep the hotkey off provider I/O. A failed key push is retried only when someone tries again.

use std::sync::Arc;

use tauri::AppHandle;

use super::overlay::Overlay;
use crate::ipc::{self, ErrorEvent};
use crate::oss::{self, DictationReadiness};

pub(super) fn route_is_current(app: &AppHandle, route: u64) -> bool {
    oss::dictation_readiness(app) == DictationReadiness::Ready(route)
}

pub(super) fn admit_press(app: &AppHandle, overlay: &Arc<Overlay>) -> bool {
    match oss::dictation_readiness(app) {
        DictationReadiness::Ready(_) => true,
        DictationReadiness::Unconfigured => {
            overlay.show_not_configured(app);
            false
        }
        DictationReadiness::Syncing => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                tracing::debug!(target: "dictation", "waiting for provider key update");
                ipc::emit_all(
                    &app,
                    ipc::EV_ERROR,
                    ErrorEvent {
                        kind: "dictation_settings_syncing".into(),
                        message: "Exec is updating your dictation settings. Try again in a moment."
                            .into(),
                        fix_deeplink: None,
                        transient: true,
                    },
                );
                oss::api_sync::retry_dictation_sync(&app).await;
            });
            false
        }
    }
}
