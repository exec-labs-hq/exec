//! A Select Area drag, in top-left display points.

use super::stroke::Point;
use crate::screen::display_rect::DisplayRect;

const MIN_EDGE: f64 = 4.0;

#[derive(Debug, Default)]
pub(super) struct Selection {
    draft: Option<(Point, Point)>,
    committed: Option<DisplayRect>,
}

impl Selection {
    pub(super) fn begin(&mut self, at: Point) -> bool {
        if !finite(at) {
            return false;
        }
        self.draft = Some((at, at));
        true
    }

    pub(super) fn extend(&mut self, to: Point) -> bool {
        let Some((_, end)) = &mut self.draft else {
            return false;
        };
        if !finite(to) || *end == to {
            return false;
        }
        *end = to;
        true
    }

    pub(super) fn end(&mut self) -> Option<bool> {
        let (start, end) = self.draft.take()?;
        let area = bounds(start, end);
        let valid = usable(area);
        if valid {
            self.committed = Some(area);
        }
        Some(valid)
    }

    pub(super) fn visible(&self) -> Option<DisplayRect> {
        self.draft
            .map(|(start, end)| bounds(start, end))
            .or(self.committed)
    }

    pub(super) fn committed(&self) -> Option<DisplayRect> {
        self.committed
    }
}

fn finite(point: Point) -> bool {
    point.x.is_finite() && point.y.is_finite()
}

fn bounds(start: Point, end: Point) -> DisplayRect {
    DisplayRect {
        x: start.x.min(end.x),
        y: start.y.min(end.y),
        width: (end.x - start.x).abs(),
        height: (end.y - start.y).abs(),
    }
}

fn usable(area: DisplayRect) -> bool {
    area.width >= MIN_EDGE && area.height >= MIN_EDGE
}

/// Clip to the display, then round inward to keep every captured pixel inside the selection.
pub(super) fn pixels(
    area: DisplayRect,
    display: DisplayRect,
    width: usize,
    height: usize,
) -> Option<DisplayRect> {
    if !area.x.is_finite()
        || !area.y.is_finite()
        || !area.width.is_finite()
        || !area.height.is_finite()
        || !display.x.is_finite()
        || !display.y.is_finite()
        || !display.width.is_finite()
        || !display.height.is_finite()
        || display.width <= 0.0
        || display.height <= 0.0
        || width == 0
        || height == 0
    {
        return None;
    }
    let x = area.x.clamp(0.0, display.width);
    let y = area.y.clamp(0.0, display.height);
    let right = (area.x + area.width).clamp(0.0, display.width);
    let bottom = (area.y + area.height).clamp(0.0, display.height);
    if !usable(DisplayRect {
        x,
        y,
        width: right - x,
        height: bottom - y,
    }) {
        return None;
    }
    let sx = width as f64 / display.width;
    let sy = height as f64 / display.height;
    let left = (x * sx).ceil();
    let top = (y * sy).ceil();
    let width = (right * sx).floor() - left;
    let height = (bottom * sy).floor() - top;
    (width > 0.0 && height > 0.0).then_some(DisplayRect {
        x: left,
        y: top,
        width,
        height,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen::ink::machine::{Effect, Event, Machine, Pen, Phase, HOLD_MS};
    use crate::screen::ink::ScreenTool;

    fn rect(x: f64, y: f64, width: f64, height: f64) -> DisplayRect {
        DisplayRect {
            x,
            y,
            width,
            height,
        }
    }

    fn armed(tool: ScreenTool) -> Machine {
        let mut machine = Machine::default();
        let effects = machine.handle(Event::KeyDown(tool), 0);
        let timer = effects
            .iter()
            .find_map(|effect| match effect {
                Effect::Timer { id, .. } => Some(*id),
                _ => None,
            })
            .expect("an option hold starts a timer");
        machine.handle(Event::Timer(timer), HOLD_MS);
        machine
    }

    #[test]
    fn reversed_drag_is_clipped_and_scaled_in_display_local_space() {
        let area = bounds(Point { x: 25.8, y: 40.2 }, Point { x: -10.0, y: 10.3 });
        let display = rect(-200.0, 800.0, 100.0, 50.0);
        assert_eq!(
            pixels(area, display, 200, 100),
            Some(rect(0.0, 21.0, 51.0, 59.0))
        );
        assert!(pixels(area, display, 1, 1).is_none());
    }

    #[test]
    fn chooser_switches_a_held_pencil_to_area_and_discards_the_pending_stroke() {
        let mut machine = armed(ScreenTool::Pencil);
        let start = Point { x: 10.0, y: 14.0 };
        let end = Point { x: 30.0, y: 40.0 };
        machine.handle(Event::Pen(Pen::Down(start)), 310);
        machine.handle(Event::Pen(Pen::Move(end)), 320);
        let pencil_settle = machine.handle(Event::Pen(Pen::Up), 330);
        let [Effect::Timer { id, .. }] = pencil_settle.as_slice() else {
            panic!("missing pencil settle timer");
        };

        assert_eq!(
            machine.handle(Event::ChooseTool(ScreenTool::Area), 340),
            vec![Effect::Repaint]
        );
        assert!(machine.handle(Event::Timer(*id), 630).is_empty());
        machine.handle(Event::Pen(Pen::Down(start)), 650);
        machine.handle(Event::Pen(Pen::Move(end)), 660);
        machine.handle(Event::Pen(Pen::Up), 670);
        let effects = machine.handle(Event::KeyUp, 680);
        assert!(effects.iter().any(|effect| matches!(
            effect,
            Effect::Capture { area: Some(area), strokes, .. }
                if *area == bounds(start, end) && strokes.is_empty()
        )));
    }

    #[test]
    fn chooser_keeps_the_inflight_capture_and_the_next_hold_uses_its_own_default() {
        let mut machine = armed(ScreenTool::Pencil);
        machine.handle(Event::Pen(Pen::Down(Point { x: 10.0, y: 14.0 })), 310);
        machine.handle(Event::Pen(Pen::Move(Point { x: 30.0, y: 40.0 })), 320);
        let settle = machine.handle(Event::Pen(Pen::Up), 330);
        let [Effect::Timer { id, .. }] = settle.as_slice() else {
            panic!("missing pencil settle timer");
        };

        let capture = machine.handle(Event::Timer(*id), 630);
        let [Effect::Capture {
            epoch, area: None, ..
        }] = capture.as_slice()
        else {
            panic!("missing pencil capture");
        };
        machine.handle(Event::ChooseTool(ScreenTool::Area), 640);
        assert_eq!(machine.phase(), Phase::Capturing);
        assert!(machine.is_current(*epoch));
        machine.handle(Event::CaptureDone(*epoch), 650);
        assert_eq!(machine.phase(), Phase::Armed);
        assert_eq!(machine.presentation().0, ScreenTool::Area);
        machine.handle(Event::KeyUp, 660);
        assert!(machine
            .handle(Event::ChooseTool(ScreenTool::Area), 670)
            .is_empty());
        machine.handle(Event::KeyDown(ScreenTool::Pencil), 680);
        assert_eq!(machine.presentation().0, ScreenTool::Pencil);
    }

    #[test]
    fn a_plain_drag_in_select_area_captures_only_the_latest_rectangle() {
        let mut machine = armed(ScreenTool::Area);

        machine.handle(Event::Pen(Pen::Down(Point { x: 30.0, y: 40.0 })), 320);
        machine.handle(Event::Pen(Pen::Move(Point { x: 10.0, y: 14.0 })), 340);
        machine.handle(Event::Pen(Pen::Up), 350);

        // A second gesture can replace the first. A click or thin drag leaves the old selection intact.
        machine.handle(Event::Pen(Pen::Down(Point { x: 60.0, y: 80.0 })), 360);
        machine.handle(Event::Pen(Pen::Move(Point { x: 75.0, y: 81.0 })), 380);
        machine.handle(Event::Pen(Pen::Up), 390);
        assert_eq!(machine.phase(), Phase::Settling);

        let capture = machine.handle(Event::KeyUp, 410);
        let Some(Effect::Capture { strokes, area, .. }) = capture
            .iter()
            .find(|effect| matches!(effect, Effect::Capture { .. }))
        else {
            panic!("Select Area did not capture");
        };
        assert!(strokes.is_empty());
        assert_eq!(*area, Some(rect(10.0, 14.0, 20.0, 26.0)));
        assert!(!capture.contains(&Effect::Release));
    }

    #[test]
    fn an_area_click_or_line_alone_does_not_capture() {
        let mut machine = armed(ScreenTool::Area);
        machine.handle(Event::Pen(Pen::Down(Point { x: 5.0, y: 5.0 })), 320);
        machine.handle(Event::Pen(Pen::Move(Point { x: 35.0, y: 5.0 })), 360);
        machine.handle(Event::Pen(Pen::Up), 370);
        let release = machine.handle(Event::KeyUp, 380);
        assert!(!release
            .iter()
            .any(|effect| matches!(effect, Effect::Capture { .. })));
        assert!(release.contains(&Effect::Release));
    }

    #[test]
    fn non_finite_or_zero_bounds_return_none_and_scales_round_inward() {
        let valid = rect(10.2, 20.4, 50.6, 30.8);
        let neg = rect(-1440.0, -200.0, 1440.0, 900.0);
        for bad in [
            rect(f64::NAN, 20.4, 50.6, 30.8),
            rect(10.2, f64::INFINITY, 50.6, 30.8),
            rect(10.2, 20.4, f64::NAN, 30.8),
            rect(10.2, 20.4, 50.6, f64::NEG_INFINITY),
            rect(10.2, 20.4, 3.9, 20.0),
        ] {
            assert_eq!(pixels(bad, neg, 1440, 900), None);
        }
        assert_eq!(
            pixels(valid, rect(-1440.0, -200.0, f64::NAN, 900.0), 1440, 900),
            None
        );
        assert_eq!(
            pixels(
                valid,
                rect(-1440.0, -200.0, 1440.0, f64::INFINITY),
                1440,
                900
            ),
            None
        );
        assert_eq!(pixels(valid, neg, 0, 900), None);
        assert_eq!(pixels(valid, neg, 1440, 0), None);
        assert_eq!(
            pixels(valid, neg, 1440, 900),
            Some(rect(11.0, 21.0, 49.0, 30.0))
        );
        assert_eq!(
            pixels(valid, neg, 2880, 1800),
            Some(rect(21.0, 41.0, 100.0, 61.0))
        );
    }
}
