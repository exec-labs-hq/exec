//! Commands the Console uses to talk back to the voice host.
//!
//! Why: when the person speaks a request, the Console sends it to their coding conversation. This
//! is how the Console reports what happened, so the voice can say it. Kept out of `main.rs`, which
//! is already well past the size budget.

use std::sync::Arc;

use tauri::{AppHandle, Manager, Runtime, Webview};

use super::bridge::WriteAcceptance;
use super::guard::console_only;
use super::tool_output;
use crate::state::Mode;
use crate::voice_keys::voice_microphone_granted;
use crate::{oss, BridgeSlot};

/// The longest report forwarded. The host speaks a short version of it anyway; the cap keeps a
/// runaway reply from exceeding the wire's frame limit.
pub(crate) const MAX_UPDATE_CHARS: usize = 4_000;

/// Report on a request the spoken conversation made: `progress`, `say`, `done` or `failed`.
#[tauri::command(rename_all = "snake_case")]
pub async fn voice_delegation_update<R: Runtime>(
    webview: Webview<R>,
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    delegation_id: String,
    kind: String,
    text: String,
) -> Result<WriteAcceptance, String> {
    console_only(&webview)?;
    let Some(bridge) = slot.get("voice_delegation_update") else {
        return Ok(WriteAcceptance::Rejected);
    };
    Ok(bridge
        .delegation_update(delegation_id, &kind, clip(text))
        .await)
}

/// The longest lesson line sent to the voice (matches MAX_SCENE_SAY_CHARS = 600).
const MAX_LINE_CHARS: usize = 600;
const MAX_NARRATE_ID_CHARS: usize = 256;

/// Ask the voice to say one lesson line word for word. Its progress arrives as `voice:narration`.
#[tauri::command(rename_all = "snake_case")]
pub async fn voice_narrate<R: Runtime>(
    webview: Webview<R>,
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    id: String,
    text: String,
) -> Result<WriteAcceptance, String> {
    // Authorize first: a webview that may not narrate must learn nothing and trigger no broadcast.
    console_only(&webview)?;
    if crate::oss::is_gemini_unconfigured(webview.app_handle()) {
        crate::oss::emit_voice_not_configured(webview.app_handle());
        return Ok(WriteAcceptance::Rejected);
    }
    let Some(bridge) = slot.get("voice_narrate") else {
        return Ok(WriteAcceptance::Rejected);
    };
    let bounded_id = id.chars().take(MAX_NARRATE_ID_CHARS).collect::<String>();
    let line = text.chars().take(MAX_LINE_CHARS).collect::<String>();
    Ok(bridge.narrate(bounded_id, line).await)
}

/// Stop the voice mid-sentence, as a lesson's stop button does. The microphone is left alone.
#[tauri::command(rename_all = "snake_case")]
pub async fn voice_stop_speaking<R: Runtime>(
    webview: Webview<R>,
    slot: tauri::State<'_, Arc<BridgeSlot>>,
) -> Result<WriteAcceptance, String> {
    console_only(&webview)?;
    let Some(bridge) = slot.get("voice_stop_speaking") else {
        return Ok(WriteAcceptance::Rejected);
    };
    Ok(bridge.stop_speaking().await)
}

/// Answer a function the voice model called (`voice:tool_call`). `output` is JSON text.
#[tauri::command(rename_all = "snake_case")]
pub async fn voice_tool_result<R: Runtime>(
    webview: Webview<R>,
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    call_id: String,
    output: String,
) -> Result<WriteAcceptance, String> {
    console_only(&webview)?;
    let Some(bridge) = slot.get("voice_tool_result") else {
        return Ok(WriteAcceptance::Rejected);
    };
    let output = tool_output::bounded(output);
    Ok(bridge.tool_result(call_id, output).await)
}

/// Legacy UI/tray wake command. Physical hotkeys use explicit PTT
/// down/up handlers; this remains for click-based surfaces that cannot be
/// held.
#[tauri::command(rename_all = "snake_case")]
pub async fn wake(
    app: AppHandle,
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    mode: Option<Mode>,
) -> Result<WriteAcceptance, String> {
    if oss::is_gemini_unconfigured(&app) {
        oss::notify_voice_not_configured(&app);
        return Ok(WriteAcceptance::Rejected);
    }
    let Some(session) = slot.get("wake") else {
        return Ok(WriteAcceptance::Rejected);
    };
    Ok(match mode {
        None => WriteAcceptance::Accepted,
        Some(Mode::PushToTalk) if voice_microphone_granted(&app).await => session.wake_tap(),
        Some(Mode::HandsFree) if voice_microphone_granted(&app).await => session.lock_handsfree(),
        Some(_) => WriteAcceptance::Rejected,
    })
}

/// Legacy UI send command: stop toggle-based capture and run the turn.
#[tauri::command(rename_all = "snake_case")]
pub async fn send(
    app: AppHandle,
    slot: tauri::State<'_, Arc<BridgeSlot>>,
) -> Result<WriteAcceptance, String> {
    if oss::is_gemini_unconfigured(&app) {
        oss::notify_voice_not_configured(&app);
        return Ok(WriteAcceptance::Rejected);
    }
    let Some(session) = slot.get("send") else {
        return Ok(WriteAcceptance::Rejected);
    };
    Ok(session.wake_tap())
}

/// Enter Mode 2 directly (click-based surfaces: the tray and the in-app voice button).
/// Routing: Voice Input Host `handsfree_start`, 1:1.
#[tauri::command(rename_all = "snake_case")]
pub async fn lock_handsfree(
    app: AppHandle,
    slot: tauri::State<'_, Arc<BridgeSlot>>,
) -> Result<WriteAcceptance, String> {
    if oss::is_gemini_unconfigured(&app) {
        oss::notify_voice_not_configured(&app);
        return Ok(WriteAcceptance::Rejected);
    }
    let Some(session) = slot.get("lock_handsfree") else {
        return Ok(WriteAcceptance::Rejected);
    };
    if !voice_microphone_granted(&app).await {
        return Ok(WriteAcceptance::Rejected);
    }
    Ok(session.lock_handsfree())
}

/// Tear the whole session down and park at warm idle.
/// Routing: Voice Input Host `barge_in` + `handsfree_stop`.
#[tauri::command(rename_all = "snake_case")]
pub async fn end_session(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("end_session") else {
        return Ok(WriteAcceptance::Rejected);
    };
    Ok(session.end_session().await)
}

/// "Not now": suppress wakes for `mins` minutes and silence anything running.
/// Routing: bridge-local snooze flag + `interrupt`/`lock_stop`.
#[tauri::command(rename_all = "snake_case")]
pub async fn snooze(slot: tauri::State<'_, Arc<BridgeSlot>>, mins: u64) -> Result<(), String> {
    let Some(session) = slot.get("snooze") else {
        return Ok(());
    };
    session.snooze(mins).await;
    Ok(())
}
/// Cut at a character boundary, never inside a multi-byte character.
fn clip(text: String) -> String {
    match text.char_indices().nth(MAX_UPDATE_CHARS) {
        Some((end, _)) => text[..end].to_string(),
        None => text,
    }
}

#[cfg(test)]
#[path = "guard_tests.rs"]
mod guard_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_short_report_is_unchanged() {
        assert_eq!(clip("done".into()), "done");
    }

    #[test]
    fn a_long_report_is_cut_to_the_cap_without_splitting_a_character() {
        let long = "é".repeat(MAX_UPDATE_CHARS + 50);
        let cut = clip(long);
        assert_eq!(cut.chars().count(), MAX_UPDATE_CHARS);
        assert!(cut.chars().all(|c| c == 'é'));
    }

    #[test]
    fn a_report_exactly_at_the_cap_is_untouched() {
        let exact = "x".repeat(MAX_UPDATE_CHARS);
        assert_eq!(clip(exact.clone()), exact);
    }
}
