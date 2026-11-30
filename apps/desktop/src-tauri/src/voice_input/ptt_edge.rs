//! Queue a held-key edge without letting a release be followed by a stale queued start.

use super::*;

pub(super) fn write(writer: &VoiceInputWriter, held: bool) -> WriteAcceptance {
    if held {
        writer.coalesced(CoalescedKey::Ptt, frame(&host::ptt_start()))
    } else {
        writer.priority_cancelling_coalesced([CoalescedKey::Ptt], frame(&host::ptt_stop()))
    }
}

pub(super) fn cancel(writer: &VoiceInputWriter, message: &HostToVoiceInput) -> WriteAcceptance {
    writer.priority_cancelling_coalesced([CoalescedKey::Ptt, CoalescedKey::Capture], frame(message))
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

    fn commands(enqueue: impl FnOnce(&VoiceInputWriter)) -> Vec<String> {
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
            line: "{\"t\":\"busy\"}\n".into(),
            label: "busy",
        });
        entered_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        enqueue(&writer);
        writer.begin_close();
        release_tx.send(()).unwrap();
        assert!(writer.wait_closed(Duration::from_secs(2)));
        let commands = written
            .lock()
            .unwrap()
            .iter()
            .map(|line| {
                serde_json::from_str::<serde_json::Value>(line).unwrap()["t"]
                    .as_str()
                    .unwrap()
                    .to_owned()
            })
            .collect();
        commands
    }

    #[test]
    fn ptt_edges_release_cannot_be_overtaken_by_a_queued_start() {
        let commands = commands(|writer| {
            assert_eq!(write(writer, true), WriteAcceptance::Accepted);
            assert_ne!(write(writer, false), WriteAcceptance::Rejected);
        });
        assert_eq!(commands.last().map(String::as_str), Some("ptt_stop"));
    }

    #[test]
    fn ptt_edges_release_precedes_normal_work_without_discarding_it() {
        let commands = commands(|writer| {
            write(writer, true);
            writer.normal(frame(&host::narrate("line".into(), "Hello".into())));
            write(writer, false);
        });
        assert_eq!(commands, ["busy", "ptt_stop", "narrate"]);
    }

    #[test]
    fn ptt_edges_release_does_not_overwrite_a_hands_free_request() {
        let commands = commands(|writer| {
            writer.coalesced(CoalescedKey::Capture, frame(&host::handsfree_start()));
            write(writer, false);
        });
        assert_eq!(commands, ["busy", "ptt_stop", "handsfree_start"]);
    }

    #[test]
    fn ptt_edges_two_hands_free_toggles_are_both_delivered_in_order() {
        let commands = commands(|writer| {
            cancel(writer, &host::handsfree_toggle());
            cancel(writer, &host::handsfree_toggle());
        });
        assert_eq!(commands, ["busy", "handsfree_toggle", "handsfree_toggle"]);
    }

    #[test]
    fn ptt_edges_explicit_hands_free_lock_retires_a_queued_hold() {
        let commands = commands(|writer| {
            write(writer, true);
            cancel(writer, &host::handsfree_start());
        });
        assert_eq!(commands, ["busy", "handsfree_start"]);
    }

    #[test]
    fn ptt_edges_end_and_release_discard_queued_starts_but_preserve_normal_work() {
        for (stop, expected) in [
            (host::end_call(), "end_call"),
            (host::release_voice(), "release_voice"),
            (host::handsfree_stop(), "handsfree_stop"),
        ] {
            let commands = commands(|writer| {
                write(writer, true);
                writer.coalesced(CoalescedKey::Capture, frame(&host::handsfree_start()));
                writer.normal(frame(&host::narrate("line".into(), "Hello".into())));
                cancel(writer, &stop);
            });
            assert_eq!(commands, ["busy", expected, "narrate"]);
        }
    }
}
