//! The destination menu: the pill's window grows to hold it, then shrinks back.
//!
//! The window is transparent and exactly as big as what it draws, so it never covers the app
//! behind it. Opening the menu makes it taller on the side with room; the pill stays where the
//! person put it, and closing returns the window to the pill's own size and place.

use tauri::{AppHandle, Manager, WebviewWindow};

use super::placement::{menu_side, MenuSide};
use super::state::CompanionStore;
use super::window::{area_of, HEIGHT, WIDTH};
use super::COMPANION_LABEL;
use super::{dismiss, frame};

#[cfg(target_os = "macos")]
#[path = "menu_dispatch.rs"]
mod dispatch;

/// The most room the menu may take, in points. Anything larger is a malformed request.
pub const MAX_EXTRA: u32 = 360;

/// The pill's own top-left corner, whether or not the menu is open above it.
fn pill_origin(window: &WebviewWindow, store: &CompanionStore) -> Result<(i32, i32), String> {
    let scale = window.scale_factor().map_err(|error| error.to_string())?;
    let at = window
        .outer_position()
        .map_err(|error| error.to_string())?
        .to_logical::<f64>(scale);
    Ok((
        at.x.round() as i32,
        at.y.round() as i32 + store.menu_offset(),
    ))
}

/// Which side of the pill a menu of `extra` points would open on, without changing anything. The
/// page lays itself out for that side first, so the pill does not move when the window then grows.
pub(super) fn side_for(
    app: &AppHandle,
    store: &CompanionStore,
    extra: u32,
) -> Result<MenuSide, String> {
    if extra > MAX_EXTRA {
        return Err("That menu is not available.".into());
    }
    let window = app
        .get_webview_window(COMPANION_LABEL)
        .ok_or("That menu is not available.")?;
    let origin = pill_origin(&window, store)?;
    let screens: Vec<_> = app
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(area_of)
        .collect();
    Ok(if extra == 0 {
        MenuSide::Below
    } else {
        menu_side(
            origin,
            (WIDTH as i32, HEIGHT as i32),
            extra as i32,
            &screens,
        )
    })
}

/// Make the window `extra` points taller (0 restores it) and say which side the menu is on.
/// Only a live call has a menu to open, but closing is always allowed.
pub(super) fn resize(
    app: &AppHandle,
    store: &CompanionStore,
    extra: u32,
) -> Result<MenuSide, String> {
    #[cfg(target_os = "macos")]
    {
        let _ = store;
        let target = app.clone();
        dispatch::run(
            objc2::MainThreadMarker::new().is_some(),
            |work| {
                app.run_on_main_thread(work)
                    .map_err(|error| error.to_string())
            },
            move || {
                let store = target.state::<CompanionStore>();
                resize_on_main(&target, &store, extra)
            },
        )
    }
    #[cfg(not(target_os = "macos"))]
    resize_on_main(app, store, extra)
}

/// Read geometry, update its offset, and resize together, without another menu transaction between.
fn resize_on_main(app: &AppHandle, store: &CompanionStore, extra: u32) -> Result<MenuSide, String> {
    if extra > 0 && store.state().is_none() {
        return Err("That menu is not available.".into());
    }
    let side = side_for(app, store, extra)?;
    let window = app
        .get_webview_window(COMPANION_LABEL)
        .ok_or("That menu is not available.")?;
    let origin = pill_origin(&window, store)?;
    let extra = extra as i32;
    let above = if side == MenuSide::Above { extra } else { 0 };
    change_frame(store, extra, above, |before| {
        frame::set(&window, before, extra, above, origin)
    })?;
    // Every resize ends the last watcher; an open menu gets one that closes it on an outside click.
    let turn = store.next_menu();
    if extra > 0 {
        dismiss::watch(app, turn);
    }
    Ok(side)
}

fn change_frame(
    store: &CompanionStore,
    extra: i32,
    above: i32,
    change: impl FnOnce((i32, i32)) -> Result<(), String>,
) -> Result<(), String> {
    let before = (store.menu_extra(), store.menu_offset());
    let mut rollback = PreviousMenu {
        store,
        before: Some(before),
    };
    // The offset changes first, so the move this causes is read as the pill staying put.
    store.set_menu(extra, above);
    change(before)?;
    rollback.before = None;
    Ok(())
}

struct PreviousMenu<'a> {
    store: &'a CompanionStore,
    before: Option<(i32, i32)>,
}

impl Drop for PreviousMenu<'_> {
    fn drop(&mut self) {
        if let Some((extra, above)) = self.before {
            self.store.set_menu(extra, above);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_native_frame_change_restores_the_previous_offset() {
        let store = CompanionStore::default();
        store.set_menu(200, 200);
        assert_eq!(
            change_frame(&store, 0, 0, |before| {
                assert_eq!(before, (200, 200));
                assert_eq!((store.menu_extra(), store.menu_offset()), (0, 0));
                Err("window closed".into())
            }),
            Err("window closed".into())
        );
        assert_eq!((store.menu_extra(), store.menu_offset()), (200, 200));
    }

    #[test]
    fn a_successful_native_frame_change_keeps_the_new_offset() {
        let store = CompanionStore::default();
        store.set_menu(200, 200);
        assert_eq!(
            change_frame(&store, 120, 0, |before| {
                assert_eq!(before, (200, 200));
                assert_eq!((store.menu_extra(), store.menu_offset()), (120, 0));
                Ok(())
            }),
            Ok(())
        );
        assert_eq!((store.menu_extra(), store.menu_offset()), (120, 0));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_timed_out_queued_transaction_changes_neither_store_nor_frame() {
        use std::sync::{mpsc, Arc};
        let store = Arc::new(CompanionStore::default());
        store.set_menu(200, 200);
        let pending_store = store.clone();
        let (queue, pending) = mpsc::sync_channel::<Box<dyn FnOnce() + Send>>(1);
        let result = dispatch::run_with_timeout(
            false,
            |work| queue.send(work).map_err(|e| e.to_string()),
            move || change_frame(&pending_store, 0, 0, |_| panic!("expired native change")),
            std::time::Duration::from_millis(5),
        );
        assert!(result.is_err());
        assert_eq!((store.menu_extra(), store.menu_offset()), (200, 200));
        pending.recv().unwrap()();
        assert_eq!((store.menu_extra(), store.menu_offset()), (200, 200));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_started_transaction_finishes_before_another_reads_its_offset() {
        use std::sync::atomic::{AtomicI32, Ordering};
        use std::sync::{mpsc, Arc};
        use std::time::Duration;

        type Work = Box<dyn FnOnce() + Send>;
        let (queue, pending) = mpsc::sync_channel::<Work>(1);
        let (entered, started) = mpsc::sync_channel(1);
        let (release, proceed) = mpsc::sync_channel(1);
        let window = std::thread::spawn(move || {
            for _ in 0..2 {
                pending.recv_timeout(Duration::from_secs(2)).unwrap()();
            }
        });
        let store = Arc::new(CompanionStore::default());
        store.set_menu(200, 200);
        let native = Arc::new(AtomicI32::new(200));
        let (first_store, first_native, first_queue) =
            (store.clone(), native.clone(), queue.clone());
        let first = std::thread::spawn(move || {
            dispatch::run_with_timeout(
                false,
                |work| first_queue.send(work).map_err(|e| e.to_string()),
                move || {
                    change_frame(&first_store, 0, 0, |before| {
                        assert_eq!(before.0, first_native.load(Ordering::Acquire));
                        entered.send(()).unwrap();
                        proceed.recv_timeout(Duration::from_secs(2)).unwrap();
                        first_native.store(0, Ordering::Release);
                        Ok(())
                    })
                },
                Duration::from_millis(5),
            )
        });
        started.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(
            first.join().unwrap().is_err(),
            "the caller's wait stays bounded"
        );

        let (queued, waiting) = mpsc::sync_channel(1);
        let (next_store, next_native) = (store.clone(), native.clone());
        let next = std::thread::spawn(move || {
            dispatch::run(
                false,
                |work| {
                    queue.send(work).map_err(|e| e.to_string())?;
                    queued.send(()).unwrap();
                    Ok(())
                },
                move || {
                    change_frame(&next_store, 120, 0, |before| {
                        assert_eq!(before, (0, 0));
                        assert_eq!(before.0, next_native.load(Ordering::Acquire));
                        next_native.store(120, Ordering::Release);
                        Ok(())
                    })
                },
            )
        });
        waiting.recv_timeout(Duration::from_secs(2)).unwrap();
        release.send(()).unwrap();
        assert_eq!(next.join().unwrap(), Ok(()));
        window.join().unwrap();
        assert_eq!(store.menu_extra(), native.load(Ordering::Acquire));
        assert_eq!(store.menu_extra(), 120);
    }
}
