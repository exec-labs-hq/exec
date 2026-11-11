//! `screen_read`: the whole look, from the display under the pointer to the text an agent gets.
//!
//! The checks that decide whether the look may happen are in `guard`; this is the real computer
//! behind them.

use objc2_app_kit::NSWorkspace;

use super::frames::{DisplayRect, Frame};
use super::guard::{self, AppId, Scene, ScreenPort, Tree};
use super::picture::RenderedImage;
use super::reading::{Rect, TextLine};
use super::{ax, capture, display, ocr, render, windows};

pub use super::guard::Reading;

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    /// Asks without showing any prompt.
    fn AXIsProcessTrusted() -> core_foundation::base::Boolean;
}

struct Computer;

fn front_app() -> Option<AppId> {
    let app = NSWorkspace::sharedWorkspace().frontmostApplication()?;
    Some(AppId {
        pid: app.processIdentifier(),
        bundle_id: app
            .bundleIdentifier()
            .map(|b| b.to_string())
            .unwrap_or_default(),
        name: app
            .localizedName()
            .map(|n| n.to_string())
            .unwrap_or_default(),
    })
}

impl ScreenPort for Computer {
    type Picture = capture::Image;

    fn accessibility_trusted(&self) -> bool {
        // SAFETY: a plain query with no arguments.
        unsafe { AXIsProcessTrusted() != 0 }
    }

    fn scene(&self) -> Scene {
        let front = front_app();
        let windows = windows::visible();
        let front_title = front
            .as_ref()
            .and_then(|app| windows.iter().find(|w| w.pid == app.pid))
            .map(|w| w.title.clone())
            .unwrap_or_default();
        Scene {
            front,
            front_title,
            windows,
        }
    }

    fn read_words(&self) -> Result<(u32, DisplayRect, Vec<TextLine>, capture::Image), String> {
        let target = display::under_pointer();
        let image = capture::capture(&target)?;
        let lines = ocr::read_text(&image, target.rect)?;
        // The picture stays in memory only until the checks pass and `render` masks it.
        Ok((target.id, target.rect, lines, image))
    }

    fn render(
        &self,
        picture: capture::Image,
        display: DisplayRect,
        secure: &[Rect],
    ) -> Result<RenderedImage, String> {
        render::render(picture, display, secure)
    }

    fn tree(&self, pid: i32) -> Tree {
        ax::snapshot(pid)
    }
}

/// Look at the display under the pointer. `register` turns that display into a frame id the agent
/// can anchor steps to; it is called only after the picture was taken, read and cleared as safe.
pub fn read_screen(register: impl FnOnce(u32, DisplayRect) -> Frame) -> Result<Reading, String> {
    guard::look(&Computer, std::process::id() as i32, register)
}
