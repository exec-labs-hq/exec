use super::super::{Provider, ToolCall};
use super::{Registry, SessionMetadata};
use exec_mcp_protocol::tool::{ToolDescriptor, ToolOutcome};
use std::sync::{Arc, Mutex, Weak};

#[derive(Default)]
struct Recorder {
    registry: Weak<Registry>,
    seen: Mutex<Vec<(String, Option<SessionMetadata>)>>,
    ended: Mutex<Vec<(String, bool)>>,
    end_during_start: bool,
    panic_during_start: bool,
}

impl Provider for Recorder {
    fn id(&self) -> &str {
        "metadata-recorder"
    }
    fn catalog(&self) -> Vec<ToolDescriptor> {
        vec![]
    }
    fn call(&self, _: ToolCall) -> ToolOutcome {
        unreachable!()
    }
    fn session_started(&self, session: &str, _: Option<&str>, _: Option<&str>, _: Option<&str>) {
        let registry = self.registry.upgrade().unwrap();
        self.seen
            .lock()
            .unwrap()
            .push((session.to_owned(), registry.session_metadata(session)));
        if self.end_during_start {
            registry.session_ended(session);
        }
        assert!(!self.panic_during_start, "synthetic callback panic");
    }
    fn session_ended(&self, session: &str) {
        let absent = self
            .registry
            .upgrade()
            .unwrap()
            .session_metadata(session)
            .is_none();
        self.ended
            .lock()
            .unwrap()
            .push((session.to_owned(), absent));
    }
}

#[test]
fn attachment_replays_live_metadata_and_replacement_uses_the_same_revision() {
    let registry = Arc::new(Registry::default());
    registry.session_started("live", None, Some("/owned"), Some("codex"));
    let metadata = registry.session_metadata("live").unwrap();
    let first = Arc::new(Recorder {
        registry: Arc::downgrade(&registry),
        ..Default::default()
    });
    registry.register(first.clone()).unwrap();
    assert_eq!(
        first.seen.lock().unwrap().as_slice(),
        &[("live".into(), Some(metadata.clone()))]
    );
    let replacement = Arc::new(Recorder {
        registry: Arc::downgrade(&registry),
        ..Default::default()
    });
    registry.register(replacement.clone()).unwrap();
    assert_eq!(
        replacement.seen.lock().unwrap().as_slice(),
        &[("live".into(), Some(metadata))]
    );
    let first_provider: Arc<dyn Provider> = first;
    registry.unregister(&first_provider);
    assert!(registry.has_provider("metadata-recorder"));
}

#[test]
fn end_is_authoritatively_removed_before_callbacks_and_never_replayed() {
    let registry = Arc::new(Registry::default());
    let recorder = Arc::new(Recorder {
        registry: Arc::downgrade(&registry),
        ..Default::default()
    });
    registry.register(recorder.clone()).unwrap();
    registry.session_started("live", None, None, None);
    registry.session_ended("live");
    assert_eq!(
        recorder.ended.lock().unwrap().as_slice(),
        &[("live".into(), true)]
    );
    let replacement = Arc::new(Recorder {
        registry: Arc::downgrade(&registry),
        ..Default::default()
    });
    registry.register(replacement.clone()).unwrap();
    assert!(replacement.seen.lock().unwrap().is_empty());
}

#[test]
fn an_end_during_replay_cannot_leave_authority_and_callbacks_can_reenter() {
    let registry = Arc::new(Registry::default());
    registry.session_started("live", None, None, None);
    let recorder = Arc::new(Recorder {
        registry: Arc::downgrade(&registry),
        end_during_start: true,
        ..Default::default()
    });
    registry.register(recorder.clone()).unwrap();
    assert!(registry.session_metadata("live").is_none());
    assert!(recorder
        .ended
        .lock()
        .unwrap()
        .iter()
        .all(|(_, absent)| *absent));
    assert!(registry.has_provider("metadata-recorder"));
}

#[test]
fn callback_panic_does_not_poison_metadata_owner_or_retain_it_by_arc_cycle() {
    let registry = Arc::new(Registry::default());
    let weak = Arc::downgrade(&registry);
    let recorder = Arc::new(Recorder {
        registry: weak.clone(),
        panic_during_start: true,
        ..Default::default()
    });
    registry.register(recorder.clone()).unwrap();
    registry.session_started("live", None, None, None);
    assert!(registry.session_metadata("live").is_some());
    registry.session_ended("live");
    assert!(registry.session_metadata("live").is_none());
    drop(registry);
    assert!(weak.upgrade().is_none());
}
