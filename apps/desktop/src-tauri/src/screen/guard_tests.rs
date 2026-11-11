use super::*;
use std::cell::{Cell, RefCell};

const DISPLAY: DisplayRect = DisplayRect {
    x: 0.0,
    y: 0.0,
    width: 1000.0,
    height: 500.0,
};
const OWN: i32 = 1;

pub(super) fn rect(x: f64, y: f64, w: f64, h: f64) -> Rect {
    Rect {
        x,
        y,
        width: w,
        height: h,
    }
}

pub(super) fn app(bundle: &str) -> AppId {
    AppId {
        pid: 42,
        bundle_id: bundle.into(),
        name: "App".into(),
    }
}

pub(super) fn window(bundle: &str, title: &str) -> WindowId {
    WindowId {
        pid: 7,
        bundle_id: bundle.into(),
        title: title.into(),
    }
}

pub(super) fn calm() -> Scene {
    Scene {
        front: Some(app("com.apple.Safari")),
        front_title: "Docs".into(),
        windows: vec![],
    }
}

pub(super) struct Fake {
    pub(super) trusted: bool,
    pub(super) scenes: RefCell<Vec<Scene>>,
    pub(super) tree: Tree,
    pub(super) after_tree: Option<Tree>,
    pub(super) captured: Cell<u32>,
    pub(super) masked: RefCell<Vec<Vec<Rect>>>,
}

impl Fake {
    pub(super) fn new(scenes: Vec<Scene>) -> Self {
        Fake {
            trusted: true,
            scenes: RefCell::new(scenes),
            tree: Tree {
                elements: vec![],
                focus: Focus::Ordinary,
                unbounded_secure: false,
            },
            after_tree: None,
            captured: Cell::new(0),
            masked: RefCell::new(Vec::new()),
        }
    }
}

impl ScreenPort for Fake {
    type Picture = ();
    fn accessibility_trusted(&self) -> bool {
        self.trusted
    }
    fn scene(&self) -> Scene {
        let mut s = self.scenes.borrow_mut();
        if s.len() > 1 {
            s.remove(0)
        } else {
            s[0].clone()
        }
    }
    fn read_words(&self) -> Result<(u32, DisplayRect, Vec<TextLine>, ()), String> {
        self.captured.set(self.captured.get() + 1);
        Ok((
            1,
            DISPLAY,
            vec![
                TextLine {
                    text: "hunter2".into(),
                    rect: rect(100.0, 100.0, 100.0, 20.0),
                },
                TextLine {
                    text: "Hello".into(),
                    rect: rect(500.0, 300.0, 100.0, 20.0),
                },
                TextLine {
                    text: "Ordinary note".into(),
                    rect: rect(800.0, 400.0, 100.0, 20.0),
                },
            ],
            (),
        ))
    }
    fn render(&self, _: (), _: DisplayRect, secure: &[Rect]) -> Result<RenderedImage, String> {
        self.masked.borrow_mut().push(secure.to_vec());
        Ok(RenderedImage {
            mime_type: "image/jpeg".into(),
            data: "AAAA".into(),
            width: 1,
            height: 1,
        })
    }
    fn tree(&self, _pid: i32) -> Tree {
        if self.captured.get() > 0 {
            if let Some(tree) = &self.after_tree {
                return tree.clone();
            }
        }
        self.tree.clone()
    }
}

pub(super) fn run(port: &Fake) -> Result<Reading, String> {
    look(port, OWN, |id, display| Frame {
        id: "f1".into(),
        display_id: id,
        display,
    })
}

#[test]
fn an_ordinary_screen_is_read_even_when_the_tree_was_cut_short() {
    let port = Fake::new(vec![calm()]);
    let reading = run(&port).unwrap();
    assert!(reading.text.contains("\"Hello\""));
}

#[test]
fn without_accessibility_nothing_is_captured() {
    let mut port = Fake::new(vec![calm()]);
    port.trusted = false;
    assert_eq!(run(&port).err().as_deref(), Some(NEEDS_ACCESSIBILITY));
    assert_eq!(port.captured.get(), 0);
}

#[test]
fn a_password_manager_in_front_blocks_before_capture() {
    let mut scene = calm();
    scene.front = Some(app("com.1password.1password"));
    let port = Fake::new(vec![scene]);
    assert_eq!(run(&port).err().as_deref(), Some(PRIVATE_SCREEN));
    assert_eq!(port.captured.get(), 0);
}

#[test]
fn any_visible_sensitive_window_blocks_even_behind_the_front_app() {
    let mut scene = calm();
    scene.windows = vec![window("com.apple.Safari", "Chase Bank - Log in")];
    let port = Fake::new(vec![scene.clone()]);
    assert_eq!(run(&port).err().as_deref(), Some(PRIVATE_SCREEN));
    scene.windows = vec![window("com.bitwarden.desktop", "")];
    assert_eq!(
        run(&Fake::new(vec![scene])).err().as_deref(),
        Some(PRIVATE_SCREEN)
    );
}

#[test]
fn a_sensitive_window_that_appears_during_capture_blocks_export() {
    let mut later = calm();
    later.windows = vec![window("com.agilebits.onepassword7", "")];
    let port = Fake::new(vec![calm(), later]);
    assert_eq!(run(&port).err().as_deref(), Some(PRIVATE_SCREEN));
}

#[test]
fn a_front_app_that_changes_during_capture_blocks_export() {
    let mut later = calm();
    later.front = Some(AppId {
        pid: 99,
        ..app("com.apple.Notes")
    });
    let port = Fake::new(vec![calm(), later]);
    assert_eq!(run(&port).err().as_deref(), Some(SCREEN_CHANGED));
}

#[test]
fn a_focused_password_field_without_bounds_blocks() {
    let mut port = Fake::new(vec![calm()]);
    port.tree.focus = Focus::SecureUnbounded;
    assert_eq!(run(&port).err().as_deref(), Some(PRIVATE_SCREEN));
    port.tree.focus = Focus::Ordinary;
    port.tree.unbounded_secure = true;
    assert_eq!(run(&port).err().as_deref(), Some(PRIVATE_SCREEN));
}

#[test]
fn a_focused_password_field_with_bounds_is_cut_out() {
    let mut port = Fake::new(vec![calm()]);
    port.tree.focus = Focus::Secure(rect(90.0, 90.0, 200.0, 40.0));
    let text = run(&port).unwrap().text;
    assert!(!text.contains("hunter2"), "{text}");
    assert!(text.contains("\"Hello\""));
}

#[test]
fn a_password_field_moving_during_capture_masks_both_observed_positions() {
    for in_tree in [false, true] {
        let mut port = Fake::new(vec![calm()]);
        let secure = rect(90.0, 90.0, 200.0, 40.0);
        if in_tree {
            port.tree.elements.push(Element {
                role: "text field".into(),
                label: String::new(),
                rect: secure,
                secure: true,
            });
        } else {
            port.tree.focus = Focus::Secure(secure);
        }
        let moved = rect(490.0, 290.0, 200.0, 40.0);
        port.after_tree = Some(Tree {
            elements: if in_tree {
                vec![Element {
                    role: "text field".into(),
                    label: String::new(),
                    rect: moved,
                    secure: true,
                }]
            } else {
                vec![]
            },
            focus: if in_tree {
                Focus::Ordinary
            } else {
                Focus::Secure(moved)
            },
            unbounded_secure: false,
        });
        let reading = run(&port).unwrap();
        assert!(
            !reading.text.contains("hunter2"),
            "captured password leaked after the field moved: {}",
            reading.text
        );
        assert!(
            !reading.text.contains("Hello"),
            "the new private position must be masked too"
        );
        assert!(reading.text.contains("Ordinary note"));
    }
}

#[test]
fn a_sensitive_window_appearing_during_post_capture_ax_blocks_export() {
    let mut later = calm();
    later.windows.push(window("com.bitwarden.desktop", "Vault"));
    let port = Fake::new(vec![calm(), calm(), later]);
    assert_eq!(run(&port).err().as_deref(), Some(PRIVATE_SCREEN));
}

#[test]
fn a_front_window_changed_during_post_capture_ax_blocks_export() {
    let mut later = calm();
    later.front_title = "Another page".into();
    let port = Fake::new(vec![calm(), calm(), later]);
    assert_eq!(run(&port).err().as_deref(), Some(SCREEN_CHANGED));
}

#[test]
fn unreadable_focused_checks_are_retryable_in_both_snapshots() {
    for after_capture in [false, true] {
        let mut port = Fake::new(vec![calm()]);
        let failed = Tree {
            focus: Focus::Unavailable,
            ..port.tree.clone()
        };
        if after_capture {
            port.after_tree = Some(failed);
        } else {
            port.tree = failed;
        }
        assert_eq!(
            run(&port).err().as_deref(),
            Some("Exec couldn't check the focused field. Try again.")
        );
    }
}
