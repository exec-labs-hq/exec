//! Main-thread access to this process's own WebKit view. Debug builds only.

use std::ffi::{c_void, CString};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Arc;
use std::time::{Duration, Instant};

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use serde::Serialize;
use tauri::{AppHandle, Manager};

const MAIN_THREAD_TIMEOUT: Duration = Duration::from_secs(5);

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct RawInfo {
    window_number: i64,
    display_id: u32,
    view_width: f64,
    view_height: f64,
    view_x: f64,
    view_y: f64,
    screen_width: f64,
    screen_height: f64,
    visible: i32,
    contained: i32,
}

#[link(name = "exec_qa_input", kind = "static")]
extern "C" {
    fn qa_native_disable_activation() -> i32;
    fn qa_native_place(window: *mut c_void, display_id: u32, show: i32) -> i32;
    fn qa_native_info(view: *mut c_void, window: *mut c_void, out: *mut RawInfo) -> i32;
    fn qa_native_action(
        view: *mut c_void,
        window: *mut c_void,
        kind: i32,
        x: f64,
        y: f64,
        utf8: *const i8,
        delta: f64,
        window_number: i64,
        display_id: u32,
    ) -> i32;
}

pub(super) fn disable_activation() -> Result<(), String> {
    let code = unsafe { qa_native_disable_activation() };
    (code == 0)
        .then_some(())
        .ok_or_else(|| "QA activation guard unavailable".into())
}

pub(super) fn place(
    app: &AppHandle,
    label: &str,
    display_id: u32,
    show: bool,
) -> Result<(), String> {
    wait_for_screen(MAIN_THREAD_TIMEOUT, || {
        with_native(app, label, move |_view, window| {
            Ok(unsafe { qa_native_place(window, display_id, i32::from(show)) })
        })
    })
}

fn wait_for_screen(
    timeout: Duration,
    mut attempt: impl FnMut() -> Result<i32, String>,
) -> Result<(), String> {
    let deadline = Instant::now() + timeout;
    loop {
        let code = attempt()?;
        match code {
            0 => return Ok(()),
            -4 if Instant::now() < deadline => {
                // Only the worker waits. Each attempt goes through Tauri's
                // main-thread callback so AppKit can process screen changes.
                std::thread::sleep(Duration::from_millis(50));
            }
            -4 => return Err("QA isolated display readiness timed out after 5 seconds".into()),
            _ => return Err(format!("QA window placement failed ({code})")),
        }
    }
}

#[cfg(test)]
mod placement_tests {
    use super::*;

    #[test]
    fn pending_screen_retries_then_places() {
        let mut attempts = 0;
        let result = wait_for_screen(Duration::from_secs(1), || {
            attempts += 1;
            Ok(if attempts == 1 { -4 } else { 0 })
        });
        assert!(result.is_ok());
        assert_eq!(attempts, 2);
    }

    #[test]
    fn placement_failures_are_never_retried() {
        for code in [-1, -2, -3] {
            let mut attempts = 0;
            assert!(wait_for_screen(Duration::from_secs(1), || {
                attempts += 1;
                Ok(code)
            })
            .is_err());
            assert_eq!(attempts, 1);
        }
    }

    #[test]
    fn pending_screen_has_a_fixed_deadline() {
        let mut attempts = 0;
        assert!(wait_for_screen(Duration::ZERO, || {
            attempts += 1;
            Ok(-4)
        })
        .unwrap_err()
        .contains("readiness timed out"));
        assert_eq!(attempts, 1);
    }

    #[test]
    fn native_dispatch_failure_stops_placement() {
        assert_eq!(
            wait_for_screen(Duration::from_secs(1), || Err("dispatch failed".into())),
            Err("dispatch failed".into())
        );
    }
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WindowInfo {
    pub window_number: i64,
    pub display_id: u32,
    pub view_width: f64,
    pub view_height: f64,
    pub view_x: f64,
    pub view_y: f64,
    pub screen_width: f64,
    pub screen_height: f64,
    pub visible: bool,
    pub contained: bool,
}

impl From<RawInfo> for WindowInfo {
    fn from(raw: RawInfo) -> Self {
        Self {
            window_number: raw.window_number,
            display_id: raw.display_id,
            view_width: raw.view_width,
            view_height: raw.view_height,
            view_x: raw.view_x,
            view_y: raw.view_y,
            screen_width: raw.screen_width,
            screen_height: raw.screen_height,
            visible: raw.visible != 0,
            contained: raw.contained != 0,
        }
    }
}

pub(super) enum Input {
    Click { x: f64, y: f64 },
    Type { x: f64, y: f64, text: String },
    Scroll { x: f64, y: f64, delta: f64 },
}

/// Tauri hands each pointer to this closure with one owned retain. Adopt all
/// three before returning so repeated QA actions do not pin WebContent.
unsafe fn adopt(pointer: *mut c_void) -> Option<Retained<AnyObject>> {
    unsafe { Retained::from_raw(pointer.cast()) }
}

fn with_native<T: Send + 'static>(
    app: &AppHandle,
    label: &str,
    action: impl FnOnce(*mut c_void, *mut c_void) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let window = app
        .get_webview_window(label)
        .ok_or_else(|| "QA window missing".to_owned())?;
    let (sender, receiver) = mpsc::sync_channel(1);
    let live = Arc::new(AtomicBool::new(true));
    let callback_live = live.clone();
    window
        .with_webview(move |platform| {
            if !callback_live.load(Ordering::Acquire) {
                let _ = sender.send(Err("QA native dispatch cancelled".to_owned()));
                return;
            }
            let (view, _controller, ns_window) = unsafe {
                (
                    adopt(platform.inner()),
                    adopt(platform.controller()),
                    adopt(platform.ns_window()),
                )
            };
            let result = match (view, ns_window) {
                (Some(view), Some(window)) => action(
                    Retained::as_ptr(&view).cast_mut().cast(),
                    Retained::as_ptr(&window).cast_mut().cast(),
                ),
                _ => Err("QA native view unavailable".to_owned()),
            };
            let _ = sender.send(result);
        })
        .map_err(|_| "QA native dispatch failed".to_owned())?;
    match receiver.recv_timeout(MAIN_THREAD_TIMEOUT) {
        Ok(result) => result,
        Err(_) => {
            live.store(false, Ordering::Release);
            app.exit(1);
            Err("QA native dispatch timed out; process is exiting".to_owned())
        }
    }
}

pub(super) fn info(app: &AppHandle, label: &str) -> Result<WindowInfo, String> {
    with_native(app, label, |view, window| {
        let mut raw = RawInfo::default();
        let code = unsafe { qa_native_info(view, window, &mut raw) };
        (code == 0)
            .then(|| raw.into())
            .ok_or_else(|| format!("QA native info failed ({code})"))
    })
}

pub(super) fn send(
    app: &AppHandle,
    label: &str,
    input: Input,
    expected: WindowInfo,
) -> Result<(), String> {
    with_native(app, label, move |view, window| {
        let (kind, x, y, text, delta) = match input {
            Input::Click { x, y } => (1, x, y, None, 0.0),
            Input::Type { x, y, text } => (
                2,
                x,
                y,
                Some(CString::new(text).map_err(|_| "QA text contains NUL")?),
                0.0,
            ),
            Input::Scroll { x, y, delta } => (3, x, y, None, delta),
        };
        let code = unsafe {
            qa_native_action(
                view,
                window,
                kind,
                x,
                y,
                text.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
                delta,
                expected.window_number,
                expected.display_id,
            )
        };
        match code {
            0 => Ok(()),
            -2 => Err("QA action changed or owned primary focus or pointer".into()),
            _ => Err(format!("QA native input failed ({code})")),
        }
    })
}
