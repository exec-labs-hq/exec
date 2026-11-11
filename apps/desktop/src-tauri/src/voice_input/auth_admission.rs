//! Native admission ids never reuse the AuthService's per-login generation.
use super::*;

pub(super) type AuthScope = (String, Option<String>, Option<String>);

pub(super) fn clear_auth(writer: &VoiceInputWriter) {
    writer.replace_pending_with_priority([frame(&host::auth_cleared())]);
}

fn publish_scoped(
    writer: &VoiceInputWriter,
    previous: &mut Option<AuthScope>,
    next: AuthScope,
    session: HostToVoiceInput,
) {
    let changed = previous.as_ref().is_some_and(|scope| *scope != next);
    let accepted = if changed {
        writer.replace_pending_with_priority([frame(&host::auth_cleared()), frame(&session)])
    } else {
        writer.priority(frame(&session))
    };
    if accepted != WriteAcceptance::Rejected {
        *previous = Some(next);
    }
}

impl Shared {
    pub(super) fn publish_auth(&self, token: String, expires_at: i64) {
        let Some(service) = self.app.try_state::<Arc<crate::auth::AuthService>>() else {
            return;
        };
        let Some(scope) = service.verified_principal_parts() else {
            return;
        };
        let admission = self.auth_admission.fetch_add(1, Ordering::Relaxed);
        if admission > i64::MAX as u64 || !self.records.retain_auth(admission) {
            return;
        }
        let mut previous = self
            .auth_scope
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        publish_scoped(
            &self.writer,
            &mut previous,
            scope,
            host::auth_session(token, expires_at, admission),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::{sync_channel, Receiver, SyncSender};

    struct PausedSink {
        entered: Option<SyncSender<()>>,
        release: Receiver<()>,
        written: Arc<Mutex<Vec<String>>>,
    }

    impl Write for PausedSink {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            if let Some(entered) = self.entered.take() {
                entered.send(()).unwrap();
                self.release.recv_timeout(Duration::from_secs(2)).unwrap();
            }
            self.written
                .lock()
                .unwrap()
                .push(String::from_utf8(bytes.to_vec()).unwrap());
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    fn queued_intents_after_publication(next: Option<AuthScope>) -> Vec<String> {
        let (entered_tx, entered_rx) = sync_channel(1);
        let (release_tx, release_rx) = sync_channel(1);
        let written = Arc::new(Mutex::new(Vec::new()));
        let writer = VoiceInputWriter::spawn(
            PausedSink {
                entered: Some(entered_tx),
                release: release_rx,
                written: written.clone(),
            },
            WRITER_LIMITS,
        );
        writer.normal(OutboundFrame {
            line: "{\"t\":\"already_writing\"}\n".into(),
            label: "already_writing",
        });
        entered_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        writer.normal(frame(&host::bind_conversation(
            Some("old-chat".into()),
            None,
            None,
            true,
        )));
        writer.normal(frame(&host::set_voice_muted(false)));
        writer.coalesced(CoalescedKey::Capture, frame(&host::ptt_start()));
        let mut previous = Some(scope("account-a", "org-one"));
        if let Some(next) = next {
            publish_scoped(
                &writer,
                &mut previous,
                next,
                host::auth_session("replacement".into(), 99, 2),
            );
        } else {
            clear_auth(&writer);
        }
        writer.begin_close();
        release_tx.send(()).unwrap();
        assert!(writer.wait_closed(Duration::from_secs(2)));
        let lines = written.lock().unwrap();
        lines
            .iter()
            .map(|line| {
                serde_json::from_str::<serde_json::Value>(line).unwrap()["t"]
                    .as_str()
                    .unwrap()
                    .to_owned()
            })
            .collect()
    }

    fn scope(user: &str, org: &str) -> AuthScope {
        (user.into(), Some(org.into()), None)
    }

    #[test]
    fn account_switch_discards_stale_bind_unmute_and_ptt_before_new_auth_is_written() {
        assert_eq!(
            queued_intents_after_publication(Some(scope("account-b", "org-one"))),
            ["already_writing", "auth_cleared", "auth_session"]
        );
    }

    #[test]
    fn same_scope_refresh_preserves_queued_voice_intents() {
        assert_eq!(
            queued_intents_after_publication(Some(scope("account-a", "org-one"))),
            [
                "already_writing",
                "auth_session",
                "bind_conversation",
                "set_voice_muted",
                "ptt_start"
            ]
        );
    }

    #[test]
    fn workspace_switch_also_discards_stale_voice_intents() {
        assert_eq!(
            queued_intents_after_publication(Some(scope("account-a", "org-two"))),
            ["already_writing", "auth_cleared", "auth_session"]
        );
    }

    #[test]
    fn signout_cannot_reopen_the_microphone_from_already_queued_unmute_and_ptt() {
        assert_eq!(
            queued_intents_after_publication(None),
            ["already_writing", "auth_cleared"]
        );
    }
}
