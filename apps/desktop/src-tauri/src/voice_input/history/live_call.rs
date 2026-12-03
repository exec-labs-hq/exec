//! Save the user's captions together when their Voice call ends. The live
//! relay does not promise a turn boundary for input transcript deltas, so
//! grouping them by call preserves the words without guessing utterances.

use std::collections::VecDeque;
use std::time::Instant;

use super::store::{clip, valid_id, MAX_TEXT_BYTES};
use super::{observe, Entry, Failure, Kind};
use crate::voice_input::protocol::{LiveCaptionMessage, LiveCaptionRole};

// The host can start a new call while an earlier connection is still closing.
const MAX_PENDING_CALLS: usize = 16;

pub(super) struct LiveVoice<S>(VecDeque<(String, Call<S>)>);

struct Call<S> {
    scope: S,
    text: String,
    line_break: bool,
    full: bool,
}

impl<S> Default for LiveVoice<S> {
    fn default() -> Self {
        Self(VecDeque::new())
    }
}

impl<S> LiveVoice<S> {
    pub(super) fn started(&mut self, id: &str, scope: S, at: i64) -> Option<(S, Entry)> {
        if !valid_id(id) || self.0.iter().any(|(key, _)| key == id) {
            return None;
        }
        let retired = if self.0.len() == MAX_PENDING_CALLS {
            let retired = self
                .0
                .pop_front()
                .and_then(|(id, call)| call.finish(&id, at));
            if retired.is_none() {
                observe("record", Instant::now(), Err(Failure::Busy));
            }
            retired
        } else {
            None
        };
        self.0.push_back((
            id.to_owned(),
            Call {
                scope,
                text: String::new(),
                line_break: false,
                full: false,
            },
        ));
        retired
    }

    pub(super) fn caption(&mut self, message: &LiveCaptionMessage) {
        let Some((_, call)) = self
            .0
            .iter_mut()
            .find(|(id, _)| id == &message.realtime_session_id)
        else {
            return;
        };
        if matches!(message.role, LiveCaptionRole::User) {
            call.append(&message.delta);
        } else {
            call.line_break = !call.text.is_empty();
        }
    }

    pub(super) fn finish(&mut self, id: &str, ended_at: i64) -> Option<(S, Entry)> {
        let index = self.0.iter().position(|(key, _)| key == id)?;
        let (_, call) = self.0.remove(index)?;
        call.finish(id, ended_at)
    }

    pub(super) fn drain(&mut self, at: i64) -> impl Iterator<Item = (S, Entry)> {
        std::mem::take(&mut self.0)
            .into_iter()
            .filter_map(move |(id, call)| call.finish(&id, at))
    }
}

impl<S> Call<S> {
    fn finish(self, id: &str, ended_at: i64) -> Option<(S, Entry)> {
        let entry = Entry::new(
            format!("call:{id}"),
            Kind::Voice,
            &self.text,
            ended_at,
            Some("Exec"),
        )?;
        Some((self.scope, entry))
    }

    fn append(&mut self, fragment: &str) {
        if fragment.is_empty() || self.full {
            return;
        }
        let text = if self.line_break {
            let trimmed = fragment.trim_start();
            if trimmed.is_empty() {
                return;
            }
            self.text.push('\n');
            self.line_break = false;
            trimmed
        } else {
            fragment
        };
        let remaining = MAX_TEXT_BYTES - self.text.len();
        self.text.push_str(clip(text, remaining));
        // Once cropped, later speech can't fill an unused UTF-8 tail; that
        // would join words that weren't adjacent in the input.
        self.full = text.len() >= remaining;
    }
}

#[cfg(test)]
#[path = "live_call_tests.rs"]
mod tests;
