//! Capture text at native speech boundaries, without the renderer or any audio.

use std::collections::VecDeque;

use tauri::AppHandle;

use super::live_call::LiveVoice;
use super::{capture_scope, record, CaptureScope, Entry, Kind, Owner};
use crate::voice_input::protocol::{
    HistoryCaptureKind, LiveCaptionMessage, RealtimeSessionStartedMessage,
    RealtimeTranscriptMessage,
};

// A new binding or rollover may connect before the previous one finishes.
const MAX_DICTATION_SESSIONS: usize = 16;

#[derive(Default)]
pub(crate) struct Sessions {
    voice: LiveVoice<CaptureScope>,
    dictation: VecDeque<(String, CaptureScope)>,
}

impl Sessions {
    pub(crate) fn started(
        &mut self,
        app: &AppHandle,
        owner: Option<String>,
        message: &RealtimeSessionStartedMessage,
    ) {
        if onboarding(message.conversation_id.as_deref()) {
            return;
        }
        let Some(scope) = owner.and_then(|owner| capture_scope(app, owner)) else {
            return;
        };
        let id = &message.realtime_session_id;
        match message.capture_kind.as_ref() {
            Some(HistoryCaptureKind::Voice) => {
                if let Some((scope, entry)) = self.voice.started(id, scope, message.started_at) {
                    record(app, scope, entry);
                }
            }
            Some(HistoryCaptureKind::ChatDictation) => {
                if self.dictation.iter().any(|(key, _)| key == id) {
                    return;
                }
                if self.dictation.len() == MAX_DICTATION_SESSIONS {
                    self.dictation.pop_front();
                }
                self.dictation.push_back((id.clone(), scope));
            }
            None => {}
        }
    }

    pub(crate) fn caption(&mut self, caption: &LiveCaptionMessage) {
        self.voice.caption(caption);
    }

    pub(crate) fn ended(&mut self, app: &AppHandle, id: &str, at: i64) {
        // Scoped dictation closes its provider after announcing the session has ended.
        // Keep its bounded admission receipt for the final transcript flushed on close.
        if let Some((scope, entry)) = self.voice.finish(id, at) {
            record(app, scope, entry);
        }
    }

    pub(crate) fn disconnected(&mut self, app: &AppHandle, at: i64) {
        for (scope, entry) in self.voice.drain(at) {
            record(app, scope, entry);
        }
    }

    pub(crate) fn transcript(&self, app: &AppHandle, message: &RealtimeTranscriptMessage) {
        let Some((_, scope)) = self
            .dictation
            .iter()
            .find(|(id, _)| id == &message.realtime_session_id)
        else {
            return;
        };
        if message.delegation_id.is_some() || onboarding(message.conversation_id.as_deref()) {
            return;
        }
        let id = format!("realtime:{}", message.message_id);
        if let Some(entry) = Entry::new(
            id,
            Kind::Dictation,
            &message.text,
            message.created_at,
            Some("Exec"),
        ) {
            record(app, scope.clone(), entry);
        }
    }
}

pub(crate) struct DictationTake {
    id: String,
    owner: Owner,
    scope: CaptureScope,
}

impl DictationTake {
    pub(crate) fn begin(app: &AppHandle, id: &str) -> Option<Self> {
        let owner = Owner::capture(app).ok()?;
        let scope = capture_scope(app, owner.id.clone())?;
        let _ = source_app(None, false)?;
        Some(Self {
            id: id.into(),
            owner,
            scope,
        })
    }

    pub(crate) fn complete(self, app: &AppHandle, id: &str, text: &str, app_name: Option<&str>) {
        if self.id != id || self.owner.current().is_err() {
            return;
        }
        if let Some(entry) = Entry::new(
            self.id,
            Kind::Dictation,
            text,
            chrono::Utc::now().timestamp_millis(),
            app_name,
        ) {
            record(app, self.scope, entry);
        }
    }
}

// None means history must not record this take. An unknown neutral app is a
// valid source with no name. The title is checked for sensitivity and discarded.
#[cfg(target_os = "macos")]
pub(crate) fn source_app(expected_pid: Option<i32>, at_delivery: bool) -> Option<Option<String>> {
    use objc2_app_kit::NSWorkspace;

    if crate::voice_input::dictation::secure_input_enabled() {
        return None;
    }
    let Some(front) = NSWorkspace::sharedWorkspace().frontmostApplication() else {
        return Some(None);
    };
    let pid = front.processIdentifier();
    if expected_pid.is_some_and(|expected| expected != pid) {
        return Some(None);
    }
    let bundle_id = front
        .bundleIdentifier()
        .map(|id| id.to_string())
        .unwrap_or_default();
    let title = crate::screen::windows::visible()
        .into_iter()
        .find(|window| window.pid == pid && !window.title.trim().is_empty())
        .map(|window| window.title)
        .or_else(|| {
            at_delivery
                .then(|| crate::voice_input::dictation::focused_window_title(pid))
                .flatten()
        });
    let focused =
        crate::context::focused_app::from_parts(&bundle_id, title.as_deref().unwrap_or_default());
    if crate::context::is_sensitive_context(&focused) {
        return None;
    }
    Some(front.localizedName().map(|name| name.to_string()))
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn source_app(_expected_pid: Option<i32>, _at_delivery: bool) -> Option<Option<String>> {
    Some(None)
}

fn onboarding(conversation: Option<&str>) -> bool {
    conversation == Some(crate::voice_input::onboarding::ONBOARDING_CONVERSATION_ID)
}
