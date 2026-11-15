//! Commands the Console uses to talk back to the voice host.
//!
//! Why: when the person speaks a request, the Console sends it to their coding conversation. This
//! is how the Console reports what happened, so the voice can say it. Kept out of `main.rs`, which
//! is already well past the size budget.

use std::sync::Arc;

use tauri::{Runtime, Webview};

use super::bridge::WriteAcceptance;
use super::guard::console_only;
use super::tool_output;
use crate::BridgeSlot;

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
    console_only(&webview)?;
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
