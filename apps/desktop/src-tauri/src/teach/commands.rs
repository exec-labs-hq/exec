//! What the Console tells the shell about a lesson. The Console is the only caller of each.
//!
//! The Console owns the call, so it decides when a spoken request may be taught, and when a lesson
//! is stopped or over. The shell decides nothing about teaching beyond what the grants allow.

use std::time::Duration;

use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State, Webview};

use super::presentation::show_step;
pub use super::presentation::Present;
use super::state::{
    clean_question, emit_end, emit_step, TeachState, FADE_EVENT, FOLLOW_UPS_EVENT, MAX_FOLLOW_UPS,
};
use super::windows;
use crate::ui_webview::is_console;

const NOT_ALLOWED: &str = "That is not available here.";

fn from_console(webview: &Webview) -> Result<(), String> {
    if is_console(webview) {
        Ok(())
    } else {
        Err(NOT_ALLOWED.into())
    }
}

/// Allow the agent in `conversation_id` to teach for the spoken request that was just delivered to it.
#[tauri::command(rename_all = "snake_case")]
pub async fn teach_begin(
    app: AppHandle,
    webview: Webview,
    state: State<'_, TeachState>,
    conversation_id: String,
    owner_conversation_id: Option<String>,
) -> Result<(), String> {
    from_console(&webview)?;
    let generation = state.next_generation();
    let owner =
        super::ownership::resolve(&app, conversation_id.clone(), owner_conversation_id).await?;
    if state.generation() != generation {
        return Err(super::ownership::UNAVAILABLE.into());
    }
    let mut navigation = state
        .navigation
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if !owner.current(&app) {
        return Err(super::ownership::UNAVAILABLE.into());
    }
    state
        .with(|grants, now| grants.begin(&conversation_id, now))
        .map_err(|refusal| refusal.message())?;
    state.clear_snapshot();
    state.record_conversation_id(owner.conversation_id.clone());
    navigation.bind(owner.clone());
    if !owner.current(&app) {
        navigation.invalidate();
        state.retire_content();
        return Err(super::ownership::UNAVAILABLE.into());
    }
    Ok(())
}

/// Add one step of a lesson the voice itself wrote. It goes through the same checks as a step an
/// agent adds with `explain_step`, and on success reaches the player as the same `teach://step`.
/// Returns the step's index, or the reason it was refused, written to be read by the model.
#[tauri::command(rename_all = "snake_case")]
pub fn teach_submit_step(
    app: AppHandle,
    webview: Webview,
    state: State<'_, TeachState>,
    conversation_id: String,
    step: String,
    title: Option<String>,
) -> Result<usize, String> {
    from_console(&webview)?;
    super::ownership::require_active(&app, &state, Some(&conversation_id))?;
    let step: Value =
        serde_json::from_str(&step).map_err(|_| "That step is not valid JSON.".to_owned())?;
    let accepted = state
        .with(|grants, now| grants.add_step(&conversation_id, step, title.as_deref(), now))
        .map_err(|refusal| refusal.message())?;
    emit_step(&app, &conversation_id, &accepted);
    Ok(accepted.index)
}

/// The voice finished writing a lesson. The player winds it up once its last step has been spoken.
#[tauri::command(rename_all = "snake_case")]
pub fn teach_finish(
    app: AppHandle,
    webview: Webview,
    state: State<'_, TeachState>,
    conversation_id: String,
) -> Result<usize, String> {
    from_console(&webview)?;
    super::ownership::require_active(&app, &state, Some(&conversation_id))?;
    let finished = state
        .with(|grants, now| grants.finish(&conversation_id, now))
        .map_err(|refusal| refusal.message())?;
    emit_end(&app, &conversation_id, &finished);
    Ok(finished.steps)
}

/// Show suggested next questions under the lesson on the Stage. Anything that is not a short plain
/// line is left out, because the model wrote it and it ends up on a button.
#[tauri::command(rename_all = "snake_case")]
pub fn teach_set_follow_ups(
    app: AppHandle,
    webview: Webview,
    state: State<'_, TeachState>,
    follow_ups: Vec<String>,
    conversation_id: Option<String>,
) -> Result<(), String> {
    from_console(&webview)?;
    super::ownership::require_active(&app, &state, conversation_id.as_deref())?;
    let kept: Vec<String> = follow_ups
        .iter()
        .filter_map(|text| clean_question(text))
        .take(MAX_FOLLOW_UPS)
        .collect();
    state.record_follow_ups(kept.clone());
    app.emit_to(windows::STAGE_LABEL, FOLLOW_UPS_EVENT, kept)
        .map_err(|e| e.to_string())
}

/// The person picked a suggested question on the Stage: hand it to the Console to ask in the chat.
#[tauri::command(rename_all = "snake_case")]
pub fn teach_ask(
    app: AppHandle,
    webview: Webview,
    state: State<'_, TeachState>,
    text: String,
) -> Result<(), String> {
    super::handoff::ask(&app, &webview, &state, text)
}

/// Stage only. Open the Exec Console on the conversation where the person has been talking.
#[tauri::command(rename_all = "snake_case")]
pub async fn teach_open_console(
    app: AppHandle,
    webview: Webview,
    completed_handoff: Option<u64>,
) -> Result<(), String> {
    super::handoff::open(&app, &webview, completed_handoff).await
}

/// The person stopped the lesson. The agent is told on its next step.
#[tauri::command(rename_all = "snake_case")]
pub fn teach_stop(
    webview: Webview,
    state: State<'_, TeachState>,
    conversation_id: String,
) -> Result<(), String> {
    from_console(&webview)?;
    state.with(|grants, _| grants.stop(&conversation_id));
    Ok(())
}

/// The request is over: stop allowing this conversation to teach.
#[tauri::command(rename_all = "snake_case")]
pub fn teach_end(
    webview: Webview,
    state: State<'_, TeachState>,
    conversation_id: String,
) -> Result<(), String> {
    from_console(&webview)?;
    state.with(|grants, _| grants.end(&conversation_id));
    Ok(())
}

/// How long marks take to fade before the overlay is hidden. Matches the page's fade.
const FADE_MS: u64 = 600;
/// Draw step `index` of a lesson, starting now. Only a step that passed validation can be drawn, and
/// it goes to the window its anchor names: the Board on the Stage, or the screen it was captured on.
/// Returns `false` when the step could not be placed (its display has changed), which is not an error.
#[tauri::command(rename_all = "snake_case")]
pub async fn teach_present(
    app: AppHandle,
    webview: Webview,
    present: Present,
) -> Result<bool, String> {
    from_console(&webview)?;
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<TeachState>();
        show_step(&app, &state, present)
    })
    .await
    .map_err(|_| "Couldn't show this lesson.".to_owned())?
}

/// What the active lesson has already shown, so a newly opened Stage or overlay window does not miss the first step.
#[tauri::command(rename_all = "snake_case")]
pub fn teach_snapshot(
    app: AppHandle,
    webview: Webview,
    state: State<'_, TeachState>,
) -> Result<super::state::TeachSnapshot, String> {
    if !super::ownership::viewer(&webview) {
        return Err(NOT_ALLOWED.into());
    }
    let current = state
        .navigation
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .owner()
        .is_none_or(|owner| owner.current(&app));
    Ok(if current {
        state.snapshot()
    } else {
        super::state::TeachSnapshot::default()
    })
}

/// Fade everything drawn, then hide the overlays. The Stage keeps its Board.
#[tauri::command(rename_all = "snake_case")]
pub fn teach_fade(
    app: AppHandle,
    webview: Webview,
    state: State<'_, TeachState>,
) -> Result<(), String> {
    from_console(&webview)?;
    fade_all(&app, &state);
    Ok(())
}

/// The body of `teach_fade`, apart from the check on who is calling.
pub(super) fn fade_all(app: &AppHandle, state: &TeachState) {
    for (label, window) in app.webview_windows() {
        if label.starts_with("teach-") {
            let _ = window.emit(FADE_EVENT, ());
        }
    }
    let asked_at = state.generation();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(FADE_MS)).await;
        let Some(state) = app.try_state::<TeachState>() else {
            return;
        };
        if state.generation() == asked_at {
            windows::hide_overlays(&app);
        }
    });
}
