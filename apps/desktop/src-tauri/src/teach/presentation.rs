//! Present validated lesson steps on the display they were captured from.
use super::{
    state::{Scene, TeachState, SCENE_EVENT},
    windows,
};
use serde::Deserialize;
use tauri::{AppHandle, Emitter};

/// A step is spoken over at most this long, so a wrong duration cannot hold marks forever.
const MAX_SAY_MS: f64 = 60_000.0;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub struct Present {
    pub(super) conversation_id: String,
    pub(super) lesson_id: String,
    pub(super) index: usize,
    pub(super) total: usize,
    pub(super) title: Option<String>,
    pub(super) started_at: f64,
    pub(super) say_ms: f64,
}

/// The body of `teach_present`, apart from the check on who is calling.
pub(super) fn show_step(
    app: &AppHandle,
    state: &TeachState,
    present: Present,
) -> Result<bool, String> {
    let owner_guard = state
        .navigation
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let owner = owner_guard.owner().ok_or(super::ownership::UNAVAILABLE)?;
    if owner.grant_key != present.conversation_id || !owner.current(app) {
        return Err(super::ownership::UNAVAILABLE.into());
    }
    if !present.started_at.is_finite() || !present.say_ms.is_finite() || present.say_ms < 0.0 {
        return Err("That timing is not valid.".into());
    }
    let step = state
        .with(|grants, _| {
            grants
                .step(&present.conversation_id, &present.lesson_id, present.index)
                .cloned()
        })
        .ok_or("That step is not part of this lesson.")?;
    // Only a step about the screen is drawn. Any other is read in the lesson's own tab once it is kept.
    if step["anchor"]["type"].as_str() != Some("frame") {
        return Ok(false);
    }
    let scene = Scene {
        lesson_id: present.lesson_id,
        title: present.title,
        index: present.index,
        total: present.total,
        step: step.clone(),
        started_at: present.started_at,
        say_ms: present.say_ms.min(MAX_SAY_MS),
    };
    state.next_generation();
    let id = step["anchor"]["frameId"].as_str().unwrap_or_default();
    let frame = state
        .frame(id)
        .ok_or("That screen capture is no longer available.")?;
    if windows::overlay_for(app, &frame)?.is_none() {
        return Ok(false);
    }
    state.record_scene(scene.clone());
    app.emit_to(windows::overlay_label(frame.display_id), SCENE_EVENT, scene)
        .map_err(|e| e.to_string())?;
    drop(owner_guard);
    Ok(true)
}
