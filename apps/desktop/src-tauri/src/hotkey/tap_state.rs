//! What the key tap's callback is allowed to touch.
//!
//! Why: the callback runs on the OS input path and may not block, so everything it uses is
//! small, owned by the tap thread, and free of locks that can poison. Keeping it apart from the
//! tap's plumbing in `fn_key.rs` makes that boundary easy to see.

use std::cell::RefCell;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{SyncSender, TrySendError};
use std::sync::Arc;

use super::chord::{Chord, Gesture, HotkeyConfig};
use super::dictate::DictateChord;

/// Mouse buttons and scrolling turn a held dictation key into a shortcut.
pub(super) const OTHER_INPUT_EVENTS: [u32; 4] = [1, 3, 22, 25];

/// Gestures dropped because the worker was behind. Read by the tap's health log.
pub(super) static DROPPED_GESTURES: AtomicU64 = AtomicU64::new(0);

/// Everything the callback is allowed to touch.
///
/// `RefCell` is sound here because the tap callback only ever runs on the tap thread's
/// runloop and nothing else holds a reference. The config is two atomics, so reading it
/// can neither block nor poison.
pub(super) struct TapState {
    pub(super) gestures: SyncSender<Gesture>,
    pub(super) config: Arc<HotkeyConfig>,
    pub(super) chord: RefCell<Chord>,
    pub(super) dictate: RefCell<DictateChord>,
}

impl TapState {
    pub(super) fn new(gestures: SyncSender<Gesture>, config: Arc<HotkeyConfig>) -> Self {
        Self {
            gestures,
            config,
            chord: RefCell::new(Chord::default()),
            dictate: RefCell::new(DictateChord::default()),
        }
    }

    /// A key or mouse button went down: if the dictation key is held, that was a shortcut.
    pub(super) fn other_input(&self) {
        if let Ok(mut dictate) = self.dictate.try_borrow_mut() {
            if let Some(gesture) = dictate.on_other_input() {
                self.emit(gesture);
            }
        }
    }

    /// Hand one gesture to the worker, never blocking the input path.
    ///
    /// A full queue means the worker is wedged. Dropping the gesture keeps
    /// the tap responsive, which is strictly better than being disabled by
    /// macOS for being slow.
    pub(super) fn emit(&self, gesture: Gesture) {
        if !self.config.admits(gesture) {
            return;
        }
        match self.gestures.try_send(gesture) {
            Ok(()) => {}
            Err(TrySendError::Full(_)) => {
                DROPPED_GESTURES.fetch_add(1, Ordering::Relaxed);
            }
            Err(TrySendError::Disconnected(_)) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hotkey::TalkKeys;
    use std::sync::mpsc::{sync_channel, TryRecvError};

    #[test]
    fn emit_drops_start_gestures_before_enqueue_while_locked_and_admits_endings() {
        let (tx, rx) = sync_channel(8);
        let config = Arc::new(HotkeyConfig::new(TalkKeys::default()));
        let state = TapState::new(tx, config.clone());

        for start in [
            Gesture::PushToTalkDown,
            Gesture::HandsFreeToggle,
            Gesture::DictateDown,
        ] {
            state.emit(start);
        }
        assert_eq!(rx.try_recv(), Err(TryRecvError::Empty));

        for ending in [
            Gesture::PushToTalkUp,
            Gesture::Escape,
            Gesture::DictateUp,
            Gesture::DictateAbort,
        ] {
            state.emit(ending);
            assert_eq!(rx.try_recv(), Ok(ending));
        }

        config.set_paused(false);
        state.emit(Gesture::PushToTalkDown);
        assert_eq!(rx.try_recv(), Ok(Gesture::PushToTalkDown));
    }
}
