//! Freeze a browser tab's page into a still image while app UI sits above it.
//!
//! The page is a native WebKit view layered over the Console's own webview, so
//! no web menu or dialog can ever draw or receive clicks above it. While one is
//! open, the UI shows a snapshot of the page in a plain element and the native
//! view steps aside (`browser_set_frozen`). The menu is then ordinary web UI
//! over ordinary web content. Closing it brings the live page straight back.

use std::sync::Mutex;
use std::time::Duration;

use base64::Engine;
use tauri::{AppHandle, State, Window};
use tokio::sync::oneshot;

use super::webview::{hosts, tab_webview};
use super::BrowserState;

/// A snapshot is a few frames of work; anything slower is treated as failed.
const SNAPSHOT_TIMEOUT: Duration = Duration::from_secs(2);

/// Capture the page as a JPEG data URL, sized to the view in device pixels.
#[tauri::command]
pub async fn browser_snapshot(
    app: AppHandle,
    window: Window,
    label: String,
) -> Result<String, String> {
    let webview = tab_webview(&app, &label)?;
    if !hosts(&window, &webview) {
        return Err("That browser tab is in another window.".to_owned());
    }
    snapshot_data_url(&webview).await
}

#[derive(Clone, Copy)]
pub(crate) enum SnapshotFormat {
    Jpeg,
    #[cfg_attr(
        not(any(debug_assertions, feature = "isolated-release-qa")),
        allow(dead_code)
    )]
    Png,
}

/// A native WebKit viewport snapshot, including its actual backing-pixel dimensions.
pub(crate) struct SnapshotImage {
    pub bytes: Vec<u8>,
    pub width: usize,
    pub height: usize,
}

/// Capture any native child page as a JPEG data URL. Shared with artifact pages, which freeze
/// under app menus the same way.
pub(crate) async fn snapshot_data_url(webview: &tauri::Webview) -> Result<String, String> {
    let image = snapshot_image(webview, SnapshotFormat::Jpeg).await?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(image.bytes);
    Ok(format!("data:image/jpeg;base64,{encoded}"))
}

/// Shared app-local capture. The caller must resolve and authorize the target view first.
pub(crate) async fn snapshot_image(
    webview: &tauri::Webview,
    format: SnapshotFormat,
) -> Result<SnapshotImage, String> {
    let (sender, receiver) = oneshot::channel::<Option<SnapshotImage>>();
    capture(webview, sender, format)?;
    let image = tokio::time::timeout(SNAPSHOT_TIMEOUT, receiver)
        .await
        .map_err(|_| "The page snapshot timed out.".to_owned())?
        .map_err(|_| "The page snapshot was dropped.".to_owned())?
        .ok_or_else(|| "The page could not be captured.".to_owned())?;
    if image.width == 0 || image.height == 0 {
        return Err("The page snapshot has no pixels.".to_owned());
    }
    Ok(image)
}

/// Hide or restore the native page without changing which tab is active, so
/// agent browser control keeps targeting it while a menu is open.
#[tauri::command]
pub fn browser_set_frozen(
    app: AppHandle,
    window: Window,
    state: State<'_, BrowserState>,
    label: String,
    frozen: bool,
) -> Result<(), String> {
    state.check_access(&label)?;
    let Ok(webview) = tab_webview(&app, &label) else {
        state.set_frozen(&label, frozen);
        return Ok(());
    };
    if !hosts(&window, &webview) {
        return Ok(());
    }
    state.set_frozen(&label, frozen);
    if state.should_show(&label) {
        webview.show()
    } else {
        webview.hide()
    }
    .map_err(|error| error.to_string())
}

#[cfg(target_os = "macos")]
fn capture(
    webview: &tauri::Webview,
    sender: oneshot::Sender<Option<SnapshotImage>>,
    format: SnapshotFormat,
) -> Result<(), String> {
    use block2::RcBlock;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};

    // NSBitmapImageFileType: keep browser previews JPEG; QA preserves transparency with PNG.
    let file_type: usize = match format {
        SnapshotFormat::Jpeg => 3,
        SnapshotFormat::Png => 4,
    };

    let sender = Mutex::new(Some(sender));
    super::native_view::with_native_view(webview, move |view| {
        let send = move |bytes: Option<SnapshotImage>| {
            if let Some(sender) = sender.lock().ok().and_then(|mut slot| slot.take()) {
                let _ = sender.send(bytes);
            }
        };
        let completion = RcBlock::new(move |image: *mut AnyObject, _error: *mut AnyObject| {
            // Never let a panic cross the WebKit callback boundary.
            let bytes = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| unsafe {
                if image.is_null() {
                    return None;
                }
                let tiff: *mut AnyObject = msg_send![image, TIFFRepresentation];
                if tiff.is_null() {
                    return None;
                }
                let rep: *mut AnyObject =
                    msg_send![class!(NSBitmapImageRep), imageRepWithData: tiff];
                if rep.is_null() {
                    return None;
                }
                let width: isize = msg_send![rep, pixelsWide];
                let height: isize = msg_send![rep, pixelsHigh];
                if width <= 0 || height <= 0 {
                    return None;
                }
                let factor: *mut AnyObject = msg_send![class!(NSNumber), numberWithDouble: 0.9f64];
                let key: *mut AnyObject = msg_send![
                    class!(NSString),
                    stringWithUTF8String: c"NSImageCompressionFactor".as_ptr()
                ];
                let properties: *mut AnyObject =
                    msg_send![class!(NSDictionary), dictionaryWithObject: factor, forKey: key];
                let data: *mut AnyObject =
                    msg_send![rep, representationUsingType: file_type, properties: properties];
                if data.is_null() {
                    return None;
                }
                let length: usize = msg_send![data, length];
                let mut bytes = vec![0u8; length];
                let () = msg_send![
                    data,
                    getBytes: bytes.as_mut_ptr().cast::<std::ffi::c_void>(),
                    length: length
                ];
                Some(SnapshotImage {
                    bytes,
                    width: width as usize,
                    height: height as usize,
                })
            }))
            .ok()
            .flatten();
            send(bytes);
        });
        unsafe {
            let nil: *mut AnyObject = std::ptr::null_mut();
            let () = msg_send![
                view,
                takeSnapshotWithConfiguration: nil,
                completionHandler: &*completion
            ];
        }
    })
    .map_err(|error| error.to_string())
}

#[cfg(not(target_os = "macos"))]
fn capture(
    _webview: &tauri::Webview,
    sender: oneshot::Sender<Option<SnapshotImage>>,
    _format: SnapshotFormat,
) -> Result<(), String> {
    let _ = sender.send(None);
    Ok(())
}
