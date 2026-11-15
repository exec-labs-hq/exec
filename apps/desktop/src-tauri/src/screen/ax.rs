//! What the front app names on screen, from the accessibility tree.
//!
//! Only labels are read, never what a person typed: a text field's content is not asked for, and a
//! password field is only marked so its place can be left out.

use std::ffi::c_void;

use core_foundation::array::CFArray;
use core_foundation::base::{CFType, TCFType};
use core_foundation::string::{CFString, CFStringRef};

use super::guard::{Focus, Tree};
use super::reading::{Element, Rect};

#[path = "ax_deadline.rs"]
pub(crate) mod deadline;
use deadline::Deadline;

type AXUIElementRef = *const c_void;
type CFTypeRef = *const c_void;

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXUIElementCreateApplication(pid: i32) -> AXUIElementRef;
    fn AXUIElementCopyAttributeValue(
        element: AXUIElementRef,
        attribute: CFStringRef,
        value: *mut CFTypeRef,
    ) -> i32;
    fn AXUIElementSetMessagingTimeout(element: AXUIElementRef, seconds: f32) -> i32;
    fn AXValueGetValue(value: CFTypeRef, kind: u32, out: *mut c_void) -> bool;
}

const AX_POINT: u32 = 1;
const AX_SIZE: u32 = 2;
/// A slow app must not hold a lesson up, and a huge tree must not be walked to the end.
const MAX_NODES: usize = 700;
const MAX_DEPTH: usize = 8;
const MAX_ELEMENTS: usize = 200;

/// Containers that only group other things: named only when they carry a label.
const QUIET_ROLES: &[&str] = &[
    "AXGroup",
    "AXScrollArea",
    "AXSplitGroup",
    "AXUnknown",
    "AXLayoutArea",
    "AXLayoutItem",
];

fn attribute_result(
    element: AXUIElementRef,
    name: &str,
    deadline: &Deadline,
) -> Result<Option<CFType>, ()> {
    let timeout = deadline.timeout().ok_or(())?;
    // SAFETY: every request uses only the remaining shared snapshot budget.
    if unsafe { AXUIElementSetMessagingTimeout(element, timeout) } != 0 {
        return Err(());
    }
    let key = CFString::new(name);
    let mut value: CFTypeRef = std::ptr::null();
    // SAFETY: `element` is live; the copy rule gives ownership of a non-null result.
    let status =
        unsafe { AXUIElementCopyAttributeValue(element, key.as_concrete_TypeRef(), &mut value) };
    if status == 0 {
        Ok((!value.is_null()).then(|| unsafe { CFType::wrap_under_create_rule(value) }))
    } else if deadline::absent(status) {
        Ok(None)
    } else {
        Err(())
    }
}
fn attribute(element: AXUIElementRef, name: &str, deadline: &Deadline) -> Option<CFType> {
    attribute_result(element, name, deadline).ok().flatten()
}

fn text(element: AXUIElementRef, name: &str, deadline: &Deadline) -> Option<String> {
    attribute(element, name, deadline)?
        .downcast::<CFString>()
        .map(|s| s.to_string())
        .filter(|s| !s.trim().is_empty())
}

fn rect_of(element: AXUIElementRef, deadline: &Deadline) -> Option<Rect> {
    let position = attribute(element, "AXPosition", deadline)?;
    let size = attribute(element, "AXSize", deadline)?;
    let (mut p, mut s) = ([0.0f64; 2], [0.0f64; 2]);
    // SAFETY: AXValue structs of kind point and size are two f64 each.
    let ok = unsafe {
        AXValueGetValue(position.as_CFTypeRef(), AX_POINT, p.as_mut_ptr().cast())
            && AXValueGetValue(size.as_CFTypeRef(), AX_SIZE, s.as_mut_ptr().cast())
    };
    (ok && p.iter().chain(s.iter()).all(|v| v.is_finite()) && s[0] > 0.0 && s[1] > 0.0).then_some(
        Rect {
            x: p[0],
            y: p[1],
            width: s[0],
            height: s[1],
        },
    )
}

/// What one node came to: nothing worth naming, a named thing, or a password field with no place.
enum Node {
    Skip,
    Named(Element),
    SecureUnbounded,
}

fn element_of(node: AXUIElementRef, deadline: &Deadline) -> Node {
    let Some(role) = text(node, "AXRole", deadline) else {
        return Node::Skip;
    };
    read_node(node, role, deadline)
}

fn read_node(node: AXUIElementRef, role: String, deadline: &Deadline) -> Node {
    let subrole = text(node, "AXSubrole", deadline).unwrap_or_default();
    let secure = role == "AXSecureTextField" || subrole == "AXSecureTextField";
    let label = text(node, "AXTitle", deadline)
        .or_else(|| text(node, "AXDescription", deadline))
        // The text of a label is what it says; the text of a field is what a person typed.
        .or_else(|| {
            if role == "AXStaticText" {
                text(node, "AXValue", deadline)
            } else {
                None
            }
        })
        .unwrap_or_default();
    if QUIET_ROLES.contains(&role.as_str()) && label.is_empty() && !secure {
        return Node::Skip;
    }
    match rect_of(node, deadline) {
        Some(rect) => Node::Named(Element {
            role: human_role(&role),
            label,
            rect,
            secure,
        }),
        None if secure => Node::SecureUnbounded,
        None => Node::Skip,
    }
}

/// The focused element when it is a password field: where it is, or that that is unknown.
fn focus_of(app: AXUIElementRef, deadline: &Deadline) -> Focus {
    let node = match attribute_result(app, "AXFocusedUIElement", deadline) {
        Ok(Some(node)) => node,
        Ok(None) => return Focus::Ordinary,
        Err(()) => return Focus::Unavailable,
    };
    let node = node.as_CFTypeRef();
    let role = match attribute_result(node, "AXRole", deadline) {
        Ok(Some(value)) => match value.downcast::<CFString>() {
            Some(role) => role.to_string(),
            None => return Focus::Unavailable,
        },
        _ => return Focus::Unavailable,
    };
    let secure = if role == "AXSecureTextField" {
        true
    } else {
        match attribute_result(node, "AXSubrole", deadline) {
            Ok(value) => value
                .and_then(|v| v.downcast::<CFString>())
                .is_some_and(|v| v == "AXSecureTextField"),
            Err(()) => return Focus::Unavailable,
        }
    };
    if secure {
        rect_of(node, deadline).map_or(Focus::SecureUnbounded, Focus::Secure)
    } else {
        Focus::Ordinary
    }
}

/// `AXStaticText` becomes `static text`, which is how an agent will say it back.
fn human_role(role: &str) -> String {
    let bare = role.strip_prefix("AX").unwrap_or(role);
    let mut out = String::new();
    for (i, c) in bare.chars().enumerate() {
        if c.is_uppercase() && i > 0 {
            out.push(' ');
        }
        out.extend(c.to_lowercase());
    }
    out
}

/// The named things in the focused window of the app with process id `pid`.
pub fn snapshot(pid: i32) -> Tree {
    let deadline = Deadline::new();
    let empty = Tree {
        elements: Vec::new(),
        focus: Focus::Ordinary,
        unbounded_secure: false,
    };
    // SAFETY: creates an owned application element, released by `wrap_under_create_rule`.
    let app = unsafe { AXUIElementCreateApplication(pid) };
    if app.is_null() {
        return Tree {
            focus: Focus::Unavailable,
            ..empty
        };
    }
    // SAFETY: wraps the owned reference so it is released when this function ends.
    let _owner = unsafe { CFType::wrap_under_create_rule(app) };
    let focus = focus_of(app, &deadline);
    let Some(window) = attribute(app, "AXFocusedWindow", &deadline)
        .or_else(|| attribute(app, "AXMainWindow", &deadline))
    else {
        return Tree { focus, ..empty };
    };
    let mut found = Vec::new();
    let mut unbounded_secure = false;
    let mut queue = std::collections::VecDeque::from([(window, 0usize)]);
    let mut visited = 0;
    while let Some((node, depth)) = queue.pop_front() {
        visited += 1;
        if visited > MAX_NODES || found.len() >= MAX_ELEMENTS || deadline.timeout().is_none() {
            break;
        }
        match element_of(node.as_CFTypeRef(), &deadline) {
            Node::Named(element) => found.push(element),
            Node::SecureUnbounded => unbounded_secure = true,
            Node::Skip => {}
        }
        if depth >= MAX_DEPTH {
            continue;
        }
        if let Some(children) = attribute(node.as_CFTypeRef(), "AXChildren", &deadline)
            .and_then(|c| c.downcast::<CFArray>())
        {
            for child in children.iter() {
                if queue.len() + visited >= MAX_NODES || deadline.timeout().is_none() {
                    break;
                }
                // SAFETY: the array owns its items; the get rule takes our own count on each.
                queue.push_back((unsafe { CFType::wrap_under_get_rule(*child) }, depth + 1));
            }
        }
    }
    Tree {
        elements: found,
        focus,
        unbounded_secure,
    }
}

#[cfg(test)]
mod tests {
    use super::human_role;

    #[test]
    fn roles_are_said_like_words() {
        assert_eq!(human_role("AXStaticText"), "static text");
        assert_eq!(human_role("AXButton"), "button");
        assert_eq!(human_role("AXMenuBarItem"), "menu bar item");
        assert_eq!(human_role("Custom"), "custom");
    }
}
