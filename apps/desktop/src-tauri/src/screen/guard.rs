//! Whether the screen may be read at all, decided before anything leaves this module.
//!
//! Why: the text of a screen is exported to an agent, so a password manager, a banking page or a
//! password box must never reach it. Ordinary apps with a big or cut-short accessibility tree are
//! still read: only what is known to be private blocks the look.
//! How it fits: `look` drives a `ScreenPort` (the real one is in `read`, tests use a fake). It
//! notes who is on screen before the picture is taken and checks that again before the text is
//! handed back, so a window that changes in between cannot slip through.

use super::frames::{DisplayRect, Frame};
use super::picture::{is_usable, RenderedImage};
use super::reading::{describe, Element, FrontApp, Rect, TextLine};
use crate::context::focused_app::FocusedApp;
use crate::context::sensitive_field_guard::is_sensitive_context;

pub const NEEDS_ACCESSIBILITY: &str = "Exec needs Accessibility permission to be sure no password is on screen. Turn it on in System Settings, Privacy and Security, Accessibility.";
pub const PRIVATE_SCREEN: &str =
    "Exec did not look at the screen because something private may be showing.";
pub const FOCUS_UNAVAILABLE: &str = "Exec couldn't check the focused field. Try again.";
pub const SCREEN_CHANGED: &str =
    "The screen changed while Exec was looking, so nothing was read. Try again.";

/// An app, named the way the denylist names it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AppId {
    pub pid: i32,
    pub bundle_id: String,
    pub name: String,
}

/// A window that is on screen.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WindowId {
    pub pid: i32,
    pub bundle_id: String,
    pub title: String,
}

/// Who and what is on screen at one moment.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Scene {
    pub front: Option<AppId>,
    pub front_title: String,
    pub windows: Vec<WindowId>,
}

/// The focused element, as far as the accessibility tree could say.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Focus {
    #[default]
    Ordinary,
    /// The focused-field privacy check failed; an absent field is still Ordinary.
    Unavailable,
    /// A password field whose place is known.
    Secure(Rect),
    /// A password field whose place could not be read: nothing can be cut around it.
    SecureUnbounded,
}

/// The accessibility reading of the front window. A cut-short tree is normal and not recorded.
#[derive(Clone, Debug, PartialEq)]
pub struct Tree {
    pub elements: Vec<Element>,
    pub focus: Focus,
    /// A password field was met in the tree but its place could not be read.
    pub unbounded_secure: bool,
}

/// Everything the look needs from the computer. The real one is in `read`.
pub trait ScreenPort {
    /// The captured picture, held in memory until every check has passed.
    type Picture;
    fn accessibility_trusted(&self) -> bool;
    fn scene(&self) -> Scene;
    /// Capture the display under the pointer and read its words. The picture is handed back, not kept.
    #[allow(clippy::type_complexity)]
    fn read_words(&self) -> Result<(u32, DisplayRect, Vec<TextLine>, Self::Picture), String>;
    /// Paint over `masks` (pixels of the output), then encode the picture bounded in size. `secure`
    /// are the same fields in display points; an implementation must mask before encoding.
    fn render(
        &self,
        picture: Self::Picture,
        display: DisplayRect,
        secure: &[Rect],
    ) -> Result<RenderedImage, String>;
    fn tree(&self, pid: i32) -> Tree;
}

pub struct Reading {
    pub frame: Frame,
    pub text: String,
    /// The display as a bounded picture with every known password field painted over.
    pub image: RenderedImage,
}

fn sensitive_app(bundle_id: &str, title: &str) -> bool {
    is_sensitive_context(&Some(FocusedApp {
        bundle_id: bundle_id.to_owned(),
        window_title: title.to_owned(),
        is_terminal: false,
        is_editor: false,
    }))
}

/// True when the front app or any visible window is one the denylist protects.
pub fn scene_is_sensitive(scene: &Scene) -> bool {
    scene.front.as_ref().is_some_and(|app| {
        matches!(
            app.bundle_id.as_str(),
            "com.apple.loginwindow" | "com.apple.SecurityAgent" | "com.apple.ScreenSaver.Engine"
        ) || sensitive_app(&app.bundle_id, &scene.front_title)
    }) || scene
        .windows
        .iter()
        .any(|w| w.bundle_id == "com.apple.SecurityAgent" || sensitive_app(&w.bundle_id, &w.title))
}

fn same_front(a: &Scene, b: &Scene) -> bool {
    a.front == b.front && a.front_title == b.front_title
}

fn checked_tree(mut tree: Tree) -> Result<Tree, String> {
    if tree.unbounded_secure || tree.focus == Focus::SecureUnbounded {
        return Err(PRIVATE_SCREEN.to_owned());
    }
    if tree.focus == Focus::Unavailable {
        return Err(FOCUS_UNAVAILABLE.to_owned());
    }
    if let Focus::Secure(rect) = tree.focus {
        tree.elements.push(Element {
            role: "secure text field".into(),
            label: String::new(),
            rect,
            secure: true,
        });
    }
    Ok(tree)
}
fn check_scene(before: &Scene, after: &Scene) -> Result<(), String> {
    if scene_is_sensitive(after) {
        return Err(PRIVATE_SCREEN.to_owned());
    }
    if !same_front(before, after) {
        return Err(SCREEN_CHANGED.to_owned());
    }
    Ok(())
}

/// Look at the screen, or say why not. Nothing is returned unless every check passed.
pub fn look(
    port: &impl ScreenPort,
    own_pid: i32,
    register: impl FnOnce(u32, DisplayRect) -> Frame,
) -> Result<Reading, String> {
    if !port.accessibility_trusted() {
        return Err(NEEDS_ACCESSIBILITY.to_owned());
    }
    let before = port.scene();
    if scene_is_sensitive(&before) {
        return Err(PRIVATE_SCREEN.to_owned());
    }
    // Exec's own windows are excluded. Without an external front window we cannot check the
    // fields in the background content that would be revealed by that exclusion.
    if before.front.as_ref().is_none_or(|app| app.pid == own_pid) {
        return Err(
            "Switch to the window you want explained, then use the talk shortcut again.".into(),
        );
    }
    // The pixels belong to capture time. A field can move while OCR runs, so both AX positions
    // protect those pixels; only the latest tree supplies ordinary element labels.
    let mut elements = if let Some(app) = before.front.as_ref().filter(|app| app.pid != own_pid) {
        checked_tree(port.tree(app.pid))?
            .elements
            .into_iter()
            .filter(|e| e.secure)
            .collect()
    } else {
        Vec::new()
    };
    let (display_id, display, lines, picture) = port.read_words()?;
    let after = port.scene();
    check_scene(&before, &after)?;
    let is_exec = after.front.as_ref().is_some_and(|a| a.pid == own_pid);
    if let Some(app) = after.front.as_ref().filter(|_| !is_exec) {
        elements.extend(checked_tree(port.tree(app.pid))?.elements);
    }
    // AX may itself take time. Recheck identity and visible denylisted windows after it finishes.
    let final_scene = port.scene();
    check_scene(&before, &final_scene)?;
    // Every password field seen before or after the capture is painted over before encoding. One
    // that cannot be placed refuses the look; the picture is dropped with it.
    let secure: Vec<Rect> = elements
        .iter()
        .filter(|e| e.secure)
        .map(|e| e.rect)
        .collect();
    if secure.iter().any(|rect| !is_usable(*rect)) {
        return Err(PRIVATE_SCREEN.to_owned());
    }
    let image = port.render(picture, display, &secure)?;
    let frame = register(display_id, display);
    let name = final_scene
        .front
        .as_ref()
        .map_or("unknown", |a| a.name.as_str());
    let text = describe(&frame, &FrontApp { name, is_exec }, &elements, &lines);
    Ok(Reading { frame, text, image })
}

#[cfg(test)]
#[path = "guard_image_tests.rs"]
mod image_tests;
#[cfg(test)]
#[path = "guard_tests.rs"]
mod tests;
