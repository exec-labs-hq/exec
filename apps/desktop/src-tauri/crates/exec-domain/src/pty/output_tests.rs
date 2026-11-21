use std::sync::mpsc::sync_channel;
use std::sync::Mutex;

use super::*;
use crate::SubscriberId;

#[derive(Default)]
struct Recording(Mutex<Vec<(String, serde_json::Value)>>);

impl EventSink for Recording {
    fn publish(&self, _: EventScope, event: &str, payload: serde_json::Value) {
        self.0.lock().unwrap().push((event.to_owned(), payload));
    }
}

fn decode(payload: &serde_json::Value) -> Vec<u8> {
    STANDARD.decode(payload.as_str().unwrap()).unwrap()
}

#[test]
fn the_ring_keeps_only_the_tail_and_counts_every_byte() {
    let mut ring = OutputRing::new(4);
    ring.push(b"ab");
    assert_eq!(
        ring.window(),
        ReplayWindow {
            start: 0,
            end: 2,
            bytes: b"ab".to_vec()
        }
    );
    ring.push(b"cdef");
    assert_eq!(
        ring.window(),
        ReplayWindow {
            start: 2,
            end: 6,
            bytes: b"cdef".to_vec()
        }
    );
    ring.push(b"0123456789");
    assert_eq!(
        ring.window(),
        ReplayWindow {
            start: 12,
            end: 16,
            bytes: b"6789".to_vec()
        }
    );
}

#[test]
fn a_sync_point_lands_between_the_output_before_it_and_the_output_after_it() {
    let events = Arc::new(Recording::default());
    let (sender, receiver) = sync_channel(8);
    let scope = EventScope::Owner(SubscriberId::from_authorized_host_id("w".to_owned()));
    let sink: Arc<dyn EventSink> = events.clone();
    let worker = std::thread::spawn(move || run_emitter(receiver, sink, scope, "t1"));

    sender.send(Output::Data(b"before".to_vec())).unwrap();
    let (reply, window) = sync_channel(1);
    sender
        .send(Output::Sync {
            nonce: "n1".into(),
            reply,
        })
        .unwrap();
    sender.send(Output::Data(b"after".to_vec())).unwrap();
    let window = window.recv().unwrap();
    drop(sender);
    worker.join().unwrap();

    // Output already read but still being coalesced is part of what came before.
    assert_eq!(
        window,
        ReplayWindow {
            start: 0,
            end: 6,
            bytes: b"before".to_vec()
        }
    );
    let seen = events.0.lock().unwrap();
    let names: Vec<_> = seen.iter().map(|(name, _)| name.as_str()).collect();
    assert_eq!(names, ["pty-data-t1", "pty-sync-t1", "pty-data-t1"]);
    assert_eq!(decode(&seen[0].1), b"before");
    assert_eq!(seen[1].1, serde_json::json!({ "nonce": "n1", "offset": 6 }));
    assert_eq!(decode(&seen[2].1), b"after");
}

#[test]
fn large_output_is_split_into_bounded_events_without_losing_a_byte() {
    let events = Arc::new(Recording::default());
    let (sender, receiver) = sync_channel(8);
    let sink: Arc<dyn EventSink> = events.clone();
    let worker =
        std::thread::spawn(move || run_emitter(receiver, sink, EventScope::Everyone, "t2"));
    let big = vec![b'x'; MAX_EVENT_BYTES * 2 + 5];
    sender.send(Output::Data(big.clone())).unwrap();
    drop(sender);
    worker.join().unwrap();
    let seen = events.0.lock().unwrap();
    assert!(seen
        .iter()
        .all(|(_, payload)| decode(payload).len() <= MAX_EVENT_BYTES));
    assert_eq!(
        seen.iter()
            .flat_map(|(_, payload)| decode(payload))
            .collect::<Vec<_>>(),
        big
    );
}
