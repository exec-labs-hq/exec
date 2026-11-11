//! Present validated lesson steps on their owned display surface.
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
    let label = match step["anchor"]["type"].as_str() {
        Some("frame") => {
            let id = step["anchor"]["frameId"].as_str().unwrap_or_default();
            let frame = state
                .frame(id)
                .ok_or("That screen capture is no longer available.")?;
            match windows::overlay_for(app, &frame)? {
                Some(_) => windows::overlay_label(frame.display_id),
                None => return Ok(false),
            }
        }
        _ => {
            windows::stage(app)?;
            windows::STAGE_LABEL.to_owned()
        }
    };
    state.record_conversation_id(Some(present.conversation_id));
    state.record_scene(scene.clone());
    app.emit_to(label, SCENE_EVENT, scene)
        .map_err(|e| e.to_string())?;
    drop(owner_guard);
    Ok(true)
}
