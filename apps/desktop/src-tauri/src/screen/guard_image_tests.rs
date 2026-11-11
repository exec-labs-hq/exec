//! What the picture is and is not made from.

use super::tests::{calm, rect, run, window, Fake};
use super::*;

#[test]
fn the_picture_is_masked_at_every_field_position_seen_before_and_after_capture() {
    let mut port = Fake::new(vec![calm()]);
    let before = rect(90.0, 90.0, 200.0, 40.0);
    let after = rect(490.0, 290.0, 200.0, 40.0);
    port.tree.focus = Focus::Secure(before);
    port.after_tree = Some(Tree {
        focus: Focus::Secure(after),
        ..port.tree.clone()
    });
    let reading = run(&port).unwrap();
    assert_eq!(reading.image.mime_type, "image/jpeg");
    let masked = port.masked.borrow();
    assert_eq!(masked.len(), 1, "encoded exactly once, with the masks");
    assert!(masked[0].contains(&before) && masked[0].contains(&after));
}

#[test]
fn no_picture_is_made_when_a_check_fails_after_capture() {
    let mut later = calm();
    later.windows = vec![window("com.bitwarden.desktop", "")];
    for scenes in [vec![calm(), later.clone()], vec![calm(), calm(), later]] {
        let port = Fake::new(scenes);
        assert!(run(&port).is_err());
        assert!(port.masked.borrow().is_empty(), "nothing was encoded");
    }
    let mut moved = calm();
    moved.front_title = "Other".into();
    let port = Fake::new(vec![calm(), moved]);
    assert_eq!(run(&port).err().as_deref(), Some(SCREEN_CHANGED));
    assert!(port.masked.borrow().is_empty());
}

#[test]
fn a_password_field_that_cannot_be_placed_refuses_the_picture() {
    for bad in [
        rect(10.0, 10.0, 0.0, 10.0),
        rect(f64::NAN, 10.0, 10.0, 10.0),
    ] {
        let mut port = Fake::new(vec![calm()]);
        port.tree.elements.push(Element {
            role: "text field".into(),
            label: String::new(),
            rect: bad,
            secure: true,
        });
        assert_eq!(run(&port).err().as_deref(), Some(PRIVATE_SCREEN));
        assert!(port.masked.borrow().is_empty());
    }
}

#[test]
fn known_unbounded_private_fields_block_in_both_snapshots() {
    for after_capture in [false, true] {
        for focused in [false, true] {
            let mut port = Fake::new(vec![calm()]);
            let mut private = port.tree.clone();
            if focused {
                private.focus = Focus::SecureUnbounded;
            } else {
                private.unbounded_secure = true;
            }
            if after_capture {
                port.after_tree = Some(private);
            } else {
                port.tree = private;
            }
            assert_eq!(run(&port).err().as_deref(), Some(PRIVATE_SCREEN));
            assert_eq!(port.captured.get(), u32::from(after_capture));
        }
    }
}

#[test]
fn no_capture_without_an_external_front_window_to_check() {
    let mut own = calm();
    own.front.as_mut().unwrap().pid = 1;
    for scene in [own, Scene::default()] {
        let port = Fake::new(vec![scene]);
        assert!(
            run(&port).is_err(),
            "hidden background windows have no privacy tree"
        );
        assert_eq!(port.captured.get(), 0, "refuse before capturing");
    }
}

#[test]
fn system_sign_in_surfaces_are_refused_before_capture() {
    for bundle in [
        "com.apple.loginwindow",
        "com.apple.SecurityAgent",
        "com.apple.ScreenSaver.Engine",
    ] {
        let mut scene = calm();
        scene.front.as_mut().unwrap().bundle_id = bundle.into();
        let port = Fake::new(vec![scene]);
        assert_eq!(run(&port).err().as_deref(), Some(PRIVATE_SCREEN));
        assert_eq!(port.captured.get(), 0);
    }
}

#[test]
fn background_credential_prompts_are_private_but_a_wallpaper_owner_alone_is_not() {
    let mut scene = calm();
    scene
        .windows
        .push(window("com.apple.SecurityAgent", "Authentication"));
    let port = Fake::new(vec![scene]);
    assert_eq!(run(&port).err().as_deref(), Some(PRIVATE_SCREEN));
    assert_eq!(port.captured.get(), 0);
    let mut scene = calm();
    scene
        .windows
        .push(window("com.apple.loginwindow", "Desktop"));
    assert!(run(&Fake::new(vec![scene])).is_ok());
}
