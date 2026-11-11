//! The one shared handle for teaching: the grants, a clock, and what is told to the Console.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Instant;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use super::grants::{Accepted, Finished, Grants};
use crate::screen::frames::{DisplayRect, Frame, FrameStore};

/// One step to draw, as the overlay and the Stage receive it.
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Scene {
    pub lesson_id: String,
    pub title: Option<String>,
    pub index: usize,
    pub total: usize,
    pub step: Value,
    /// Epoch milliseconds when the sentence became audible. Every window animates from this one clock.
    pub started_at: f64,
    pub say_ms: f64,
}

#[derive(Clone, Default, Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TeachSnapshot {
    pub conversation_id: Option<String>,
    pub scenes: Vec<Scene>,
    pub follow_ups: Vec<String>,
}

pub(crate) const CONSOLE: &str = "console";
/// A lesson step arrived and passed validation.
pub(crate) const STEP_EVENT: &str = "teach://step";
/// The agent finished the lesson.
pub(crate) const END_EVENT: &str = "teach://end";
/// A step to draw, sent to the overlay or the Stage.
pub(crate) const SCENE_EVENT: &str = "teach://scene";
/// Questions the lesson suggests next, shown on the Stage.
pub(crate) const FOLLOW_UPS_EVENT: &str = "teach://follow-ups";
/// The person picked a suggested question on the Stage. The Console asks it.
pub(crate) const ASK_EVENT: &str = "teach://ask";
/// The person asked the Stage to open the Console on the lesson's conversation.
pub(crate) const OPEN_EVENT: &str = "teach://open";
/// Everything drawn should fade away.
pub(crate) const FADE_EVENT: &str = "teach://fade";

/// Most suggested questions shown under a lesson, and the longest one. They are shown as buttons.
pub(super) const MAX_FOLLOW_UPS: usize = 3;
const MAX_QUESTION_CHARS: usize = 80;

/// A question as it may be shown or asked: one printable line, trimmed, never empty.
pub(super) fn clean_question(text: &str) -> Option<String> {
    let text = text.trim();
    let valid = !text.is_empty()
        && text.chars().count() <= MAX_QUESTION_CHARS
        && !text.chars().any(char::is_control);
    valid.then(|| text.to_owned())
}

pub struct TeachState {
    grants: Mutex<Grants>,
    pub(super) navigation: Mutex<super::navigation_state::Navigation>,
    frames: Mutex<FrameStore>,
    snapshot: Mutex<TeachSnapshot>,
    /// Counts scenes shown, so a fade that was asked for earlier cannot hide a later scene.
    generation: AtomicU64,
    started: Instant,
}

impl Default for TeachState {
    fn default() -> Self {
        Self {
            grants: Mutex::default(),
            navigation: Mutex::default(),
            frames: Mutex::default(),
            snapshot: Mutex::default(),
            generation: AtomicU64::new(0),
            started: Instant::now(),
        }
    }
}

impl TeachState {
    /// Milliseconds since launch. Only differences matter, so no wall clock is needed.
    pub fn now_ms(&self) -> u64 {
        u64::try_from(self.started.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    /// Run `f` on the grants with the current time. A poisoned lock still holds whole data.
    pub fn with<R>(&self, f: impl FnOnce(&mut Grants, u64) -> R) -> R {
        let now = self.now_ms();
        let mut guard = self
            .grants
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        f(&mut guard, now)
    }
}

impl TeachState {
    /// A scene is about to be shown. Returns the new count.
    pub fn next_generation(&self) -> u64 {
        self.generation.fetch_add(1, Ordering::AcqRel) + 1
    }

    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }

    /// Remember a capture, so a step can be drawn on that display later.
    pub fn insert_frame(&self, display_id: u32, display: DisplayRect) -> Frame {
        self.frames
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(display_id, display)
    }

    pub fn frame(&self, id: &str) -> Option<Frame> {
        self.frames
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(id)
            .cloned()
    }

    pub(super) fn retire_content(&self) {
        self.next_generation();
        self.with(|grants, _| *grants = Grants::default());
        *self
            .frames
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = FrameStore::default();
        self.clear_snapshot();
    }

    pub fn clear_snapshot(&self) {
        let mut guard = self
            .snapshot
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *guard = TeachSnapshot::default();
    }

    pub fn record_conversation_id(&self, conversation_id: Option<String>) {
        let Some(id) = conversation_id else {
            return;
        };
        let trimmed = id.trim();
        if trimmed.is_empty() || trimmed.starts_with("voice-lesson:") {
            return;
        }
        let mut guard = self
            .snapshot
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.conversation_id = Some(trimmed.to_owned());
    }

    pub fn record_scene(&self, scene: Scene) {
        let mut guard = self
            .snapshot
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if guard
            .scenes
            .first()
            .is_some_and(|existing| existing.lesson_id != scene.lesson_id)
        {
            guard.scenes.clear();
        }
        if let Some(slot) = guard
            .scenes
            .iter_mut()
            .find(|existing| existing.index == scene.index)
        {
            *slot = scene;
        } else {
            guard.scenes.push(scene);
        }
    }

    pub fn record_follow_ups(&self, follow_ups: Vec<String>) {
        let mut guard = self
            .snapshot
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.follow_ups = follow_ups;
    }

    pub fn snapshot(&self) -> TeachSnapshot {
        self.snapshot
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }
}

pub(crate) fn emit_step(app: &AppHandle, conversation: &str, accepted: &Accepted) {
    let _ = app.emit_to(
        CONSOLE,
        STEP_EVENT,
        json!({
            "conversationId": conversation,
            "lessonId": accepted.lesson_id,
            "index": accepted.index,
            "step": accepted.step,
            "title": accepted.title,
        }),
    );
}

pub(crate) fn emit_end(app: &AppHandle, conversation: &str, finished: &Finished) {
    let _ = app.emit_to(
        CONSOLE,
        END_EVENT,
        json!({ "conversationId": conversation, "lessonId": finished.lesson_id, "steps": finished.steps }),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_scene(lesson_id: &str, index: usize, started_at: f64) -> Scene {
        Scene {
            lesson_id: lesson_id.into(),
            title: Some("Loops".into()),
            index,
            total: 2,
            step: json!({ "anchor": { "type": "board" }, "say": "Step" }),
            started_at,
            say_ms: 1500.0,
        }
    }

    #[test]
    fn snapshot_records_scenes_and_follow_ups_and_resets_across_lessons() {
        let state = TeachState::default();
        assert_eq!(state.snapshot(), TeachSnapshot::default());

        let s0 = sample_scene("l1", 0, 100.0);
        let s1 = sample_scene("l1", 1, 200.0);
        state.record_conversation_id(Some("conv-1".into()));
        state.record_conversation_id(Some("voice-lesson:call-9".into()));
        state.record_scene(s0.clone());
        state.record_scene(s1.clone());
        state.record_follow_ups(vec!["What next?".into()]);
        assert_eq!(
            state.snapshot(),
            TeachSnapshot {
                conversation_id: Some("conv-1".into()),
                scenes: vec![s0, s1.clone()],
                follow_ups: vec!["What next?".into()],
            }
        );

        let s0_replayed = sample_scene("l1", 0, 300.0);
        state.record_scene(s0_replayed.clone());
        assert_eq!(state.snapshot().scenes, vec![s0_replayed, s1]);

        let next_lesson = sample_scene("l2", 0, 400.0);
        state.record_scene(next_lesson.clone());
        assert_eq!(state.snapshot().scenes, vec![next_lesson]);

        state.clear_snapshot();
        assert_eq!(state.snapshot(), TeachSnapshot::default());
    }

    #[test]
    fn a_suggested_question_must_be_one_short_plain_line() {
        assert_eq!(
            clean_question("  What about a while loop?  ").as_deref(),
            Some("What about a while loop?")
        );
        assert_eq!(clean_question(""), None);
        assert_eq!(clean_question("   "), None);
        assert_eq!(clean_question("two\nlines"), None);
        assert_eq!(clean_question(&"x".repeat(MAX_QUESTION_CHARS + 1)), None);
        assert!(clean_question(&"x".repeat(MAX_QUESTION_CHARS)).is_some());
    }
}

#[cfg(test)]
#[path = "lifecycle_tests.rs"]
mod lifecycle_tests;
