//! Ordered event delivery, independent of the native event implementation.
pub(super) fn pair<T>(
    down: T,
    up: T,
    stop: impl Fn() -> Option<&'static str>,
    mut post: impl FnMut(T),
) -> Result<(), &'static str> {
    if let Some(reason) = stop() {
        return Err(reason);
    }
    post(down);
    post(up);
    stop().map_or(Ok(()), Err)
}
pub(super) fn click<T>(
    movement: T,
    down: T,
    up: T,
    stop: impl Fn() -> Option<&'static str>,
    mut post: impl FnMut(T),
) -> Result<(), &'static str> {
    if let Some(reason) = stop() {
        return Err(reason);
    }
    post(movement);
    pair(down, up, stop, post)
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};
    #[test]
    fn takeover_after_movement_prevents_mouse_down() {
        let stopped = Cell::new(false);
        let events = RefCell::new(Vec::new());
        let result = click(
            "move",
            "down",
            "up",
            || stopped.get().then_some("stopped"),
            |event| {
                events.borrow_mut().push(event);
                stopped.set(true);
            },
        );
        assert_eq!(&*events.borrow(), &["move"]);
        assert_eq!(result, Err("stopped"));
    }
    #[test]
    fn takeover_after_down_releases_and_reports_cancellation() {
        let stopped = Cell::new(false);
        let events = RefCell::new(Vec::new());
        let result = pair(
            "down",
            "up",
            || stopped.get().then_some("stopped"),
            |event| {
                events.borrow_mut().push(event);
                stopped.set(true);
            },
        );
        assert_eq!(&*events.borrow(), &["down", "up"]);
        assert_eq!(result, Err("stopped"));
    }
    #[test]
    fn already_cancelled_pair_posts_nothing() {
        assert_eq!(
            pair(
                "down",
                "up",
                || Some("stopped"),
                |_| panic!("must not post")
            ),
            Err("stopped")
        );
    }
}
