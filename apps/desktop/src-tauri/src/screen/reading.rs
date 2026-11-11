//! What an agent is told about a captured screen: text only, with fractions it can draw on.
//!
//! Why: agents never receive the picture. They get the names of what is on screen (from the
//! accessibility tree, which knows roles and labels) and the words in it that nothing names (read
//! on this computer from the capture), each with where it sits as a 0 to 1 fraction of the display.
//! That is enough to say "ring the Send button" without ever sending pixels anywhere.
//! Passwords are never part of it: a secure field is skipped, and so is any text drawn over one.

use super::frames::{DisplayRect, Frame};

/// Lines of each kind, and characters in all. A busy screen is summarised, never dumped.
const MAX_ELEMENTS: usize = 80;
const MAX_TEXT_LINES: usize = 80;
const MAX_CHARS: usize = 9_000;
const MAX_LABEL_CHARS: usize = 60;

/// A rectangle in the same logical points as its display.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Element {
    pub role: String,
    pub label: String,
    pub rect: Rect,
    /// A password field. It is never named, and text drawn over it is not read out.
    pub secure: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct TextLine {
    pub text: String,
    pub rect: Rect,
}

/// Who is in front, for the first line of the reading.
pub struct FrontApp<'a> {
    pub name: &'a str,
    /// Exec's own windows are not captured, so when Exec is in front nothing of it is described.
    pub is_exec: bool,
}

/// A rectangle as fractions of `display`, clipped to it, or `None` when it is off that display.
pub fn fractions(rect: Rect, display: DisplayRect) -> Option<[f64; 4]> {
    if display.width <= 0.0 || display.height <= 0.0 {
        return None;
    }
    let left = ((rect.x - display.x) / display.width).max(0.0);
    let top = ((rect.y - display.y) / display.height).max(0.0);
    let right = ((rect.x + rect.width - display.x) / display.width).min(1.0);
    let bottom = ((rect.y + rect.height - display.y) / display.height).min(1.0);
    (right > left && bottom > top).then(|| {
        [
            round(left),
            round(top),
            round(right - left),
            round(bottom - top),
        ]
    })
}

fn round(value: f64) -> f64 {
    (value * 1000.0).round() / 1000.0
}

fn clean(text: &str) -> String {
    let single: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    single
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(MAX_LABEL_CHARS)
        .collect()
}

fn overlaps(a: Rect, b: Rect) -> bool {
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

fn show(rect: [f64; 4]) -> String {
    format!("[{} {} {} {}]", rect[0], rect[1], rect[2], rect[3])
}

/// The reading for `frame`: where it is, who is in front, what is named, and what is written.
pub fn describe(
    frame: &Frame,
    app: &FrontApp<'_>,
    elements: &[Element],
    lines: &[TextLine],
) -> String {
    let display = frame.display;
    let secure: Vec<Rect> = elements
        .iter()
        .filter(|e| e.secure)
        .map(|e| e.rect)
        .collect();
    let mut out = format!(
        "frameId: {}\nDisplay {}x{} points. Every [x y width height] below is a fraction (0 to 1) of this display, x to the right, y downward. Use frameId and these fractions only for marks over this screen. If the person asks for a separate board, use a board anchor and lay out a new diagram there.\n",
        frame.id, display.width.round(), display.height.round()
    );
    if app.is_exec {
        out.push_str("Front app: Exec. Exec's own windows are not captured; only what is behind them is described.\n");
    } else {
        out.push_str(&format!("Front app: {}\n", clean(app.name)));
    }

    out.push_str("\nNamed elements:\n");
    let named: Vec<String> = elements
        .iter()
        .filter(|e| !e.secure && !clean(&e.label).is_empty())
        .filter_map(|e| {
            Some(format!(
                "{} \"{}\" {}",
                clean(&e.role),
                clean(&e.label),
                show(fractions(e.rect, display)?)
            ))
        })
        .take(MAX_ELEMENTS)
        .collect();
    push_lines(&mut out, &named, "none found");

    out.push_str("\nText on screen:\n");
    let written: Vec<String> = lines
        .iter()
        .filter(|l| !secure.iter().any(|s| overlaps(*s, l.rect)))
        .filter(|l| !clean(&l.text).is_empty())
        .filter_map(|l| {
            Some(format!(
                "\"{}\" {}",
                clean(&l.text),
                show(fractions(l.rect, display)?)
            ))
        })
        .take(MAX_TEXT_LINES)
        .collect();
    push_lines(&mut out, &written, "none read");
    if !secure.is_empty() {
        out.push_str("\nA password field is on screen. It and the text over it are left out.\n");
    }
    if out.chars().count() > MAX_CHARS {
        out = out.chars().take(MAX_CHARS).collect::<String>() + "\n(cut: too much on screen)";
    }
    out
}

fn push_lines(out: &mut String, lines: &[String], none: &str) {
    if lines.is_empty() {
        out.push_str(&format!("  ({none})\n"));
    }
    for line in lines {
        out.push_str(&format!("  {line}\n"));
    }
}

#[cfg(test)]
#[path = "reading_tests.rs"]
mod tests;
