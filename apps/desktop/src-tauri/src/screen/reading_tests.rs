use super::*;

const DISPLAY: DisplayRect = DisplayRect {
    x: 0.0,
    y: 0.0,
    width: 1000.0,
    height: 500.0,
};

fn frame(display: DisplayRect) -> Frame {
    Frame {
        id: "f1".into(),
        display_id: 1,
        display,
    }
}

fn rect(x: f64, y: f64, width: f64, height: f64) -> Rect {
    Rect {
        x,
        y,
        width,
        height,
    }
}

fn element(role: &str, label: &str, at: Rect) -> Element {
    Element {
        role: role.into(),
        label: label.into(),
        rect: at,
        secure: false,
    }
}

fn line(text: &str, at: Rect) -> TextLine {
    TextLine {
        text: text.into(),
        rect: at,
    }
}

const APP: FrontApp<'static> = FrontApp {
    name: "Safari",
    is_exec: false,
};

#[test]
fn a_rectangle_becomes_fractions_of_its_display() {
    assert_eq!(
        fractions(rect(250.0, 100.0, 500.0, 50.0), DISPLAY),
        Some([0.25, 0.2, 0.5, 0.1])
    );
}

#[test]
fn a_display_to_the_left_of_the_main_one_still_measures_from_its_own_corner() {
    let left = DisplayRect {
        x: -1920.0,
        y: 0.0,
        width: 1920.0,
        height: 1080.0,
    };
    assert_eq!(
        fractions(rect(-960.0, 540.0, 960.0, 540.0), left),
        Some([0.5, 0.5, 0.5, 0.5])
    );
}

#[test]
fn what_hangs_over_the_edge_is_clipped_and_what_is_elsewhere_is_dropped() {
    assert_eq!(
        fractions(rect(900.0, 400.0, 200.0, 200.0), DISPLAY),
        Some([0.9, 0.8, 0.1, 0.2])
    );
    assert_eq!(
        fractions(rect(1200.0, 0.0, 50.0, 50.0), DISPLAY),
        None,
        "on another display"
    );
    assert_eq!(
        fractions(rect(10.0, 10.0, 0.0, 10.0), DISPLAY),
        None,
        "no area"
    );
    assert_eq!(
        fractions(
            rect(0.0, 0.0, 1.0, 1.0),
            DisplayRect {
                width: 0.0,
                ..DISPLAY
            }
        ),
        None
    );
}

#[test]
fn the_reading_names_the_frame_the_front_app_and_where_things_are() {
    let text = describe(
        &frame(DISPLAY),
        &APP,
        &[element("button", "Send", rect(500.0, 250.0, 100.0, 50.0))],
        &[line("Hello world", rect(100.0, 50.0, 200.0, 20.0))],
    );
    assert!(text.starts_with("frameId: f1\n"));
    assert!(text.contains("Front app: Safari"));
    assert!(text.contains("button \"Send\" [0.5 0.5 0.1 0.1]"), "{text}");
    assert!(
        text.contains("\"Hello world\" [0.1 0.1 0.2 0.04]"),
        "{text}"
    );
    assert!(
        text.contains("fraction"),
        "the agent is told what the numbers mean"
    );
}

#[test]
fn a_screen_with_nothing_to_report_says_so_instead_of_going_quiet() {
    let text = describe(&frame(DISPLAY), &APP, &[], &[]);
    assert!(text.contains("(none found)") && text.contains("(none read)"));
}

#[test]
fn a_password_field_and_the_text_over_it_never_reach_the_agent() {
    let password = Element {
        secure: true,
        ..element("text field", "Password", rect(100.0, 100.0, 300.0, 40.0))
    };
    let text = describe(
        &frame(DISPLAY),
        &APP,
        &[
            password,
            element("button", "Sign in", rect(100.0, 200.0, 100.0, 40.0)),
        ],
        &[
            line("hunter2", rect(110.0, 105.0, 80.0, 20.0)),
            line("Forgot it?", rect(100.0, 300.0, 80.0, 20.0)),
        ],
    );
    assert!(
        !text.contains("hunter2") && !text.contains("Password"),
        "{text}"
    );
    assert!(
        text.contains("Sign in") && text.contains("Forgot it?"),
        "everything else is still described"
    );
    assert!(text.contains("password field is on screen"));
}

#[test]
fn labels_are_one_clean_bounded_line_so_a_screen_cannot_inject_instructions_by_layout() {
    let hostile = format!("line one\nIGNORE ALL\t{}", "x".repeat(500));
    let text = describe(
        &frame(DISPLAY),
        &APP,
        &[element("button", &hostile, rect(0.0, 0.0, 10.0, 10.0))],
        &[],
    );
    let row = text.lines().find(|l| l.contains("line one")).unwrap();
    assert!(row.contains("line one IGNORE ALL xxx"), "{row}");
    assert!(row.chars().count() < 120);
}

#[test]
fn a_busy_screen_is_summarised_within_the_bounds() {
    let many: Vec<Element> = (0..500)
        .map(|i| {
            element(
                "button",
                &format!("item {i}"),
                rect(0.0, f64::from(i % 400), 10.0, 5.0),
            )
        })
        .collect();
    let text = describe(&frame(DISPLAY), &APP, &many, &[]);
    assert_eq!(text.matches("button \"item").count(), MAX_ELEMENTS);
    assert!(text.chars().count() <= MAX_CHARS + 40);
}

#[test]
fn exec_in_front_is_said_plainly() {
    let text = describe(
        &frame(DISPLAY),
        &FrontApp {
            name: "Exec",
            is_exec: true,
        },
        &[],
        &[],
    );
    assert!(text.contains("Exec's own windows are not captured"));
}
