//! Builds `ExportRunDeps` for an admitted `studio_export_start` job without holding a host lease.

use std::path::PathBuf;
use std::sync::Arc;

use crate::studio::video::helper::HelperConfig;
use crate::studio::video::job::{precheck::OsSystemProbe, run_types::ExportRunDeps};
use crate::studio::{
    host::errors,
    popout,
    state::{Project, StudioState},
};

pub(super) fn build_export_deps(
    state: &Arc<StudioState>,
    project: Arc<Project>,
    exe: PathBuf,
    project_id: String,
    local_epoch: u64,
    account_epoch: u64,
) -> ExportRunDeps {
    let media_for_src = state.media.clone();
    let state_for_done = state.clone();
    let state_for_ev = state.clone();
    let pid_for_ev = project_id.clone();
    let pid_for_done = project_id;

    ExportRunDeps {
        config: HelperConfig::new(exe, state.app_data_dir.clone()),
        derive: Some(state.derive.clone()),
        probe: Arc::new(OsSystemProbe),
        resolve_source: Arc::new(move |hash, ext| {
            if ext.eq_ignore_ascii_case("woff2") {
                media_for_src.resolve_font_path(&project, hash)
            } else {
                media_for_src.resolve_media_path(&project, hash, ext)
            }
        }),
        on_complete: Arc::new(move |final_path| {
            let st = state_for_done.clone();
            let pid = pid_for_done.clone();
            Box::pin(async move {
                // Brief host/registry lease at completion to register the viewer handle.
                let _host_lease = st.host.owned_lease();
                st.require_epoch(local_epoch)?;
                let reg = st.media.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    reg.register_export_handle(&pid, local_epoch, account_epoch, &final_path)
                })
                .await
                .map_err(|_| errors::unavailable())?
            })
        }),
        on_event: Arc::new(move |mut payload| {
            if payload.project_id.is_none() {
                payload.project_id = Some(pid_for_ev.clone());
            }
            if state_for_ev.require_epoch(local_epoch).is_ok() {
                popout::emit_studio(&state_for_ev.app, "studio://export", payload);
            }
        }),
    }
}
