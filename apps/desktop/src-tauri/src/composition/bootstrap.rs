//! Desktop startup and lifecycle composition.
use crate::{
    artifacts, auth, browser, build_app_menu, computer, daemon_supervisor, doc,
    finish_application_setup, handle_app_menu_event, handle_window_event, install_fatal_panic_hook,
    instance_lock, maybe_trigger_fatal_test, qa, ssh_hosts, studio, workspace_paths, AppStatus,
    BridgeSlot,
};
use std::sync::Arc;
use tauri::Manager;

fn autostart_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    let builder = tauri_plugin_autostart::Builder::new().app_name("Exec");
    #[cfg(target_os = "macos")]
    let builder = builder.macos_launcher(tauri_plugin_autostart::MacosLauncher::LaunchAgent);
    builder.build()
}

pub(super) fn run() {
    // Install fatal evidence before constructing Tauri. This path intentionally
    // has no Tauri, SQLite, or async-runtime dependency because a main-thread
    // panic may abort while those subsystems are unavailable.
    let (run_sentinel, sentinel_context, fatal_recorder) = install_fatal_panic_hook();
    maybe_trigger_fatal_test();
    sentinel_context.publish("desktop.started");
    tracing::info!(
        target: "app",
        version = env!("CARGO_PKG_VERSION"),
        channel = fatal_recorder.build_channel(),
        commit = option_env!("EXEC_BUILD_COMMIT").unwrap_or("unknown"),
        pid = std::process::id(),
        "exec starting"
    );
    if qa::prepare_application().is_err() {
        tracing::error!(target: "qa", "qa startup preparation failed");
        exec_runtime_logging::shutdown();
        std::process::exit(1);
    }
    let sentinel_context_for_setup = sentinel_context.clone();

    // Minted before the builder so the protocol handler and the commands share
    // one registry. Two registries would mean a capability that exists for the
    // command layer and does not exist for the reader.
    let document_registry = doc::DocumentRegistry::new();
    let registry_for_protocol = document_registry.clone();

    let builder = tauri::Builder::default()
        .manage(document_registry)
        // Per-tab navigation state for the built-in browser, shared by every
        // browser_* command. See src/browser/mod.rs.
        .manage(browser::BrowserState::default())
        .manage(computer::ComputerState::default())
        .manage(crate::keep_awake::KeepAwake::default())
        .manage(crate::companion::CompanionStore::default())
        .manage(crate::screen_grant::ScreenGrantState::default())
        .manage(crate::voice_input::onboarding::OnboardingVoiceState::default())
        // Serves document bytes from an open descriptor, addressed only by an
        // opaque capability. See src/doc/protocol.rs.
        .register_uri_scheme_protocol(doc::protocol::SCHEME, move |_app, request| {
            doc::protocol::handle(&registry_for_protocol, &request)
        })
        // The Computer use mirror's live frame, for the Console webview only.
        // See src/computer/frame.rs.
        .register_asynchronous_uri_scheme_protocol(computer::frame::SCHEME, computer::frame::handle)
        .register_asynchronous_uri_scheme_protocol(
            studio::media_scheme::SCHEME,
            studio::media_scheme::handle,
        )
        // Autostart via launch agent; actual enable/disable is a console setting later.
        .plugin(autostart_plugin())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .menu(build_app_menu)
        .on_menu_event(handle_app_menu_event);

    builder
        .invoke_handler(super::invoke::handler())
        .on_window_event(|window, event| {
            studio::file_operations::handle_drop(window, event);
            handle_window_event(window, event);
        })
        // A Console UI load (launch or Reload) starts with no browser tabs, so
        // any native browser pages left from the previous load have no owner.
        .on_page_load(|webview, payload| {
            if webview.label() == "console"
                && matches!(payload.event(), tauri::webview::PageLoadEvent::Started)
            {
                browser::release_all_tabs(webview.app_handle());
                artifacts::page::commands::release_person_pages(webview.app_handle());
                crate::screen_grant::clear_all(webview.app_handle());
                crate::voice_settings::lock_voice_for_app(webview.app_handle());
            }
        })
        .setup(move |app| {
            app.manage(fatal_recorder.clone());
            app.manage(sentinel_context_for_setup.clone());
            qa::validate_profile(app.handle()).map_err(std::io::Error::other)?;
            if qa::enabled() {
                std::fs::create_dir_all(qa::home_root(app.handle())?)?;
            }
            if let (Ok(visible), Ok(private)) = (
                workspace_paths::visible_roots(app.handle()),
                workspace_paths::private_roots(app.handle()),
            ) {
                fatal_recorder.set_workspace_roots([visible.root, private.root]);
            }
            setup_app(app)
        })
        // build+run (instead of the one-shot run) so the exit event is
        // observable: the Voice Input Host child MUST be stopped and reaped on quit or
        // a headless node process outlives the app.
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(move |app_handle, event| {
            if let tauri::RunEvent::ExitRequested { code, api, .. } = &event {
                if let Some(state) = app_handle.try_state::<Arc<studio::state::StudioState>>() {
                    if state.request_exit(*code, api) {
                        return;
                    }
                }
                if let Some(supervisor) =
                    app_handle.try_state::<Arc<daemon_supervisor::DaemonSupervisor>>()
                {
                    supervisor.request_full_quit(*code, api);
                }
            }
            if let tauri::RunEvent::Exit = event {
                exec_domain::operation::process::ChildProcessRegistry::global()
                    .terminate_all(std::time::Duration::from_millis(500));
                if let Some(ssh) = app_handle.try_state::<Arc<ssh_hosts::SshHostRouter>>() {
                    ssh.shutdown();
                }
                if let Some(supervisor) =
                    app_handle.try_state::<Arc<daemon_supervisor::DaemonSupervisor>>()
                {
                    supervisor.shutdown();
                }
                // the child (if one was spawned) still dies promptly on
                // its own via stdin EOF when our pipes close with the process.
                if let Some(slot) = app_handle.try_state::<Arc<BridgeSlot>>() {
                    if let Some(bridge) = slot.get("exit shutdown") {
                        // Blocks ≤2 s (bridge shutdown grace) - exit path only.
                        bridge.shutdown();
                    }
                }
                if let Some(history) =
                    app_handle.try_state::<crate::voice_input::history::History>()
                {
                    history.flush();
                }
                crate::metrics::persist_pending();
                sentinel_context.publish("desktop.shutdown");
                if sentinel_context.shutdown() {
                    run_sentinel.mark_graceful();
                } else {
                    run_sentinel.record_shutdown_timeout();
                }
                tracing::info!(target: "app", "exec stopped");
                exec_runtime_logging::shutdown();
            }
        });
}

/// Build every long-lived object and connect the seams. Order matters and is
/// commented inline; anything that can fail loudly should fail here, at boot,
/// not mid-conversation.
fn setup_app(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    // Start as accessory only for the short setup interval before the real
    // desktop window is shown. Showing that window switches
    // the app back to Regular so the Dock icon and native menu appear.
    #[cfg(target_os = "macos")]
    app.set_activation_policy(tauri::ActivationPolicy::Accessory);

    // 1. The bridge SLOT - managed empty, filled by the boot task in step 6.
    //    Every intent surface (tray, hotkey, the 13 webview commands, window
    //    events) reaches Voice Input Host through it and drops intents (with a log)
    //    while boot is still running. Blocking setup on the boot itself would
    //    freeze the app UI-less - no tray, no hotkey - for up to the 15 s
    //    Voice Input Host handshake timeout on a slow launch.
    let slot = Arc::new(BridgeSlot::new());
    app.manage(slot.clone());

    // 1b. The initial-state notebook: a webview that mounts after a broadcast
    //     pulls the current picture from here (get_state). Managed before the
    //     boot task so a fast boot FAILURE has somewhere to record its error.
    let status = Arc::new(AppStatus::default());
    app.manage(status.clone());

    // The desktop takes a lightweight GUI-instance lock only. `execd` owns the
    // data-root lock, migrations, Store, durable services, and background work.
    let data_root = app.path().app_data_dir()?;
    app.manage(instance_lock::InstanceLock::acquire(&data_root)?);
    app.manage(crate::voice_input::history::History::start(&data_root));
    app.manage(Arc::new(crate::onboarding_store::OnboardingStore::open(
        &data_root,
    )));
    app.manage(crate::oss::OssState::open(&data_root));
    app.manage(crate::updater::UpdateCoordinator::new(
        app.package_info().version.to_string(),
    ));
    // Reap stale video job temp directories from crashed runs once at boot (no idle timer).
    let _ = studio::video::job::reaper::reap_stale_job_dirs(&data_root);
    // Voice preferences are read here, before the tray and hotkey are built, because whether
    // voice starts at all is decided from them.
    let voice_settings = Arc::new(crate::voice_settings::VoiceSettingsState::open(&data_root));
    let app_for_voice_lock = app.handle().clone();
    voice_settings.set_on_lock_change(move |unlocked| {
        if unlocked {
            crate::voice_input::onboarding::reset(&app_for_voice_lock);
            crate::voice_input::dictation::clear_onboarding(&app_for_voice_lock);
            let handle = app_for_voice_lock.clone();
            tauri::async_runtime::spawn(async move {
                crate::voice_input::wake::sync_on_host_ready(&handle).await;
            });
        } else {
            crate::voice_input::dictation::reset(&app_for_voice_lock);
            crate::companion::clear(&app_for_voice_lock);
        }
        crate::tray::refresh(&app_for_voice_lock);
    });
    crate::voice_settings::set_voice_input_enabled(voice_settings.get().enabled);
    app.manage(voice_settings);
    app.state::<crate::companion::CompanionStore>()
        .attach(&data_root);
    // Browser profiles: history, saved passwords, sign-ins. Opened after the
    // instance lock so only one Exec ever writes their files; never fails setup.
    app.manage(browser::BrowserProfile::open(&data_root));
    browser::resume_removals(app.handle().clone());

    // Clerk remains in the desktop because it owns the webview session. The
    // client presents its public principal to execd and answers short-lived
    // credential requests on the authenticated reverse channel.
    let auth_service = auth::AuthService::with_storage(&data_root);
    if !app.manage(auth_service.clone()) {
        return Err("authentication state was already initialized".into());
    }
    // The image catalog, paid generation and usage sync read the cloud client from state (contracts 13.0).
    // An invalid base URL is not fatal: those calls then report the existing cloud_unavailable error.
    let _ = crate::cloud_api::register_client(app);
    let supervisor =
        daemon_supervisor::DaemonSupervisor::new(app.handle().clone(), auth_service.clone())
            .map_err(|_| std::io::Error::other("Exec could not prepare its local engine."))?;
    app.manage(supervisor.clone());
    let _ = ssh_hosts::install(app.handle(), auth_service.clone(), supervisor.clone())
        .map_err(|_| std::io::Error::other("Exec could not prepare SSH hosts."))?;

    let artifacts_state = artifacts::state::ArtifactState::new(
        app.handle().clone(),
        auth_service.clone(),
        supervisor.clone(),
    );
    app.manage(artifacts_state);

    let canvas =
        studio::state::StudioState::new(app.handle().clone(), auth_service, supervisor.clone())
            .map_err(|_| std::io::Error::other("Exec could not prepare Canvas."))?;
    if !app.manage(canvas) {
        return Err("Canvas state was already initialized".into());
    }

    // The supervisor publishes the app's tool catalog when it connects.
    supervisor.start_in_background();
    crate::usage_sync::install(app.handle().clone());
    crate::metrics::install(app.handle().clone());
    finish_application_setup(app.handle(), slot)
}
