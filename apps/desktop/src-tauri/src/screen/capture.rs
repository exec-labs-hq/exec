//! One picture of one display, taken with ScreenCaptureKit, without Exec's own windows in it.
//!
//! The picture is read on this computer (`ocr`) and dropped. It is taken only when an agent calls
//! `screen_read` during a lesson the person asked for by voice, and macOS shows its own recording
//! indicator while it happens.

use std::sync::mpsc;
use std::time::Duration;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::AnyThread;
use objc2_core_graphics::CGImage;
use objc2_foundation::{NSArray, NSError};
use objc2_screen_capture_kit::{
    SCContentFilter, SCDisplay, SCScreenshotManager, SCShareableContent, SCStreamConfiguration,
    SCWindow,
};

use super::display::Target;

pub(crate) const STEP_TIMEOUT: Duration = Duration::from_secs(3);

/// A finished picture. A `CGImage` never changes after it is made, so passing it between threads is safe.
pub struct Image(pub Retained<CGImage>);
// SAFETY: CGImage is immutable and reference counted atomically.
unsafe impl Send for Image {}

struct Content(Retained<SCShareableContent>);
// SAFETY: SCShareableContent is an immutable snapshot.
unsafe impl Send for Content {}

/// Why a capture did not happen, in words that can be shown to a person.
pub const NEEDS_PERMISSION: &str = "Exec needs Screen Recording permission to look at the screen. Turn it on in System Settings, Privacy and Security, Screen Recording.";

fn shareable_content() -> Result<Retained<SCShareableContent>, String> {
    let (tx, rx) = mpsc::channel();
    let block = RcBlock::new(
        move |content: *mut SCShareableContent, error: *mut NSError| {
            // SAFETY: the pointers are valid for the duration of the callback; `retain` takes our own count.
            let result = unsafe { Retained::retain(content) }
                .map(Content)
                .ok_or(error.is_null());
            let _ = tx.send(result);
        },
    );
    // SAFETY: the block outlives the call, and the callback only touches its own captures.
    unsafe { SCShareableContent::getShareableContentWithCompletionHandler(&block) };
    match rx.recv_timeout(STEP_TIMEOUT) {
        Ok(Ok(content)) => Ok(content.0),
        Ok(Err(_)) => Err(NEEDS_PERMISSION.to_owned()),
        Err(_) => Err("Looking at the screen took too long.".to_owned()),
    }
}

/// Which of this process's windows a capture leaves out.
#[derive(Clone, Copy, Debug)]
pub enum Leave {
    /// Every one: what an agent reads on its own must not include Exec's own windows.
    AllOwn,
    /// Only this window, so the person can ask about Exec's own screens too.
    Only(u32),
}

/// Capture `target`, leaving out every window of this process.
pub fn capture(target: &Target) -> Result<Image, String> {
    capture_leaving(target, Leave::AllOwn)
}

/// Capture `target`, leaving out the windows `leave` names.
pub fn capture_leaving(target: &Target, leave: Leave) -> Result<Image, String> {
    let content = shareable_content()?;
    // SAFETY: plain property reads on retained objects.
    let (display, excluded) = unsafe {
        let displays = content.displays();
        let display: Retained<SCDisplay> = displays
            .iter()
            .find(|d| d.displayID() == target.id)
            .ok_or_else(|| "That display is not available to capture.".to_owned())?;
        let own = std::process::id() as i32;
        let windows: Vec<Retained<SCWindow>> = content
            .windows()
            .iter()
            .filter(|w| match leave {
                Leave::AllOwn => w
                    .owningApplication()
                    .is_some_and(|app| app.processID() == own),
                Leave::Only(id) => w.windowID() == id,
            })
            .collect();
        (display, NSArray::from_retained_slice(&windows))
    };
    // SAFETY: the display and the array are alive for the call.
    let filter = unsafe {
        SCContentFilter::initWithDisplay_excludingWindows(
            SCContentFilter::alloc(),
            &display,
            &excluded,
        )
    };
    let config = unsafe { SCStreamConfiguration::new() };
    // SAFETY: setters on a configuration we own.
    unsafe {
        config.setWidth(((target.rect.width * target.scale) as usize).max(1));
        config.setHeight(((target.rect.height * target.scale) as usize).max(1));
        config.setShowsCursor(false);
    }
    let (tx, rx) = mpsc::channel();
    let block = RcBlock::new(move |image: *mut CGImage, _error: *mut NSError| {
        // SAFETY: valid for the callback; `retain` takes our own count.
        let _ = tx.send(unsafe { Retained::retain(image) }.map(Image));
    });
    // SAFETY: the filter, configuration and block outlive the call.
    unsafe {
        SCScreenshotManager::captureImageWithFilter_configuration_completionHandler(
            &filter,
            &config,
            Some(&block),
        )
    };
    match rx.recv_timeout(STEP_TIMEOUT) {
        Ok(Some(image)) => Ok(image),
        Ok(None) => Err(NEEDS_PERMISSION.to_owned()),
        Err(_) => Err("Looking at the screen took too long.".to_owned()),
    }
}
