use super::*;
use crate::loops::schedule::runner::{CurrentUser, LoopNotificationDelivery};
use crate::loops::schedule::runtime::LoopScheduleRuntime;
use crate::NullEventSink;

#[test]
fn controlled_scheduler_waits_for_the_in_flight_blocking_pass_without_aborting_it() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let (stop, mut receiver) = watch::channel(false);
    let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel(1);
    let (release_tx, release_rx) = std::sync::mpsc::sync_channel(1);
    let task = runtime.spawn(async move {
        tokio::task::spawn_blocking(move || {
            ready_tx.send(()).unwrap();
            let _ = release_rx.recv();
        })
        .await
        .unwrap();
        if !*receiver.borrow() {
            let _ = receiver.changed().await;
        }
    });
    ready_rx.recv_timeout(Duration::from_secs(1)).unwrap();
    let mut owner = ScheduleControl {
        stop,
        tasks: vec![task],
        joined: 0,
        panicked: 0,
    };
    assert_eq!(owner.join(Duration::from_millis(20)).pending, 1);
    release_tx.send(()).unwrap();
    assert_eq!(
        owner.join(Duration::from_secs(1)),
        ScheduleShutdown {
            joined: 1,
            pending: 0,
            panicked: 0
        }
    );
}

#[test]
fn controlled_scheduler_stop_interrupts_the_long_idle_tick() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let (stop, mut receiver) = watch::channel(false);
    let task = runtime.spawn(async move {
        tokio::select! {_=receiver.changed()=>{},_=tokio::time::sleep(TICK)=>{}}
    });
    let mut owner = ScheduleControl {
        stop,
        tasks: vec![task],
        joined: 0,
        panicked: 0,
    };
    assert_eq!(owner.join(Duration::from_secs(1)).pending, 0);
}

struct GateUser {
    calls: std::sync::atomic::AtomicUsize,
    first_entered: std::sync::mpsc::SyncSender<()>,
    first_release: std::sync::Mutex<std::sync::mpsc::Receiver<()>>,
    second_entered: std::sync::mpsc::SyncSender<()>,
}

impl CurrentUser for GateUser {
    fn current_user_id(&self) -> Option<String> {
        let n = self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
        if n == 1 {
            let _ = self.first_entered.send(());
            let _ = self
                .first_release
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(2));
        } else if n == 2 {
            let _ = self.second_entered.send(());
        }
        Some("user-1".into())
    }
}

struct NoopNotifications;
impl LoopNotificationDelivery for NoopNotifications {
    fn deliver<'a>(
        &'a self,
        _: &'a Arc<crate::store::Store>,
        _: &'a str,
    ) -> Pin<Box<dyn Future<Output = Result<(), &'static str>> + Send + 'a>> {
        Box::pin(async { Ok(()) })
    }
}

#[test]
fn wake_during_in_flight_pass_triggers_immediate_follow_up_pass() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let store = Arc::new(crate::store::Store::open_in_memory().unwrap());
    let loop_runtime = Arc::new(LoopScheduleRuntime::new());
    let (first_entered_tx, first_entered_rx) = std::sync::mpsc::sync_channel(1);
    let (release_tx, release_rx) = std::sync::mpsc::sync_channel(1);
    let (second_entered_tx, second_entered_rx) = std::sync::mpsc::sync_channel(1);
    let host = Arc::new(LoopScheduleHost {
        runtime: loop_runtime.clone(),
        store,
        events: Arc::new(NullEventSink),
        notifications: Arc::new(NoopNotifications),
        current_user: Arc::new(GateUser {
            calls: std::sync::atomic::AtomicUsize::new(0),
            first_entered: first_entered_tx,
            first_release: std::sync::Mutex::new(release_rx),
            second_entered: second_entered_tx,
        }),
    });
    let (_stop_tx, stop_rx) = watch::channel(false);
    fn ok_pass(
        _: Arc<LoopScheduleHost>,
        _: String,
    ) -> Pin<Box<dyn Future<Output = crate::loops::schedule::PassOutcome> + Send>> {
        Box::pin(async { Ok(()) })
    }

    let _entered = runtime.enter();
    let handle = spawn(host, "scheduler", ok_pass, stop_rx, None);
    runtime.block_on(tokio::task::yield_now());
    loop_runtime.wake();
    first_entered_rx
        .recv_timeout(Duration::from_secs(1))
        .unwrap();
    // Emit a wake WHILE pass 1 is actively running!
    loop_runtime.wake();
    release_tx.send(()).unwrap();
    let ran_immediately = second_entered_rx
        .recv_timeout(Duration::from_millis(500))
        .is_ok();
    handle.abort();
    assert!(
        ran_immediately,
        "wake emitted during an active pass must not be lost"
    );
}

#[test]
fn every_subscribed_pass_loop_observes_a_wake_emitted_mid_pass_exactly_once() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let loop_runtime = LoopScheduleRuntime::new();
    let mut scheduler = loop_runtime.subscribe_wakes();
    let mut delivery = loop_runtime.subscribe_wakes();
    // Neither loop is waiting: both are mid-pass. Two wakes coalesce into one.
    loop_runtime.wake();
    loop_runtime.wake();
    runtime.block_on(async {
        let soon = Duration::from_millis(200);
        for wakes in [&mut scheduler, &mut delivery] {
            assert!(tokio::time::timeout(soon, wakes.wait()).await.is_ok());
            assert!(
                tokio::time::timeout(Duration::from_millis(50), wakes.wait())
                    .await
                    .is_err(),
                "a coalesced wake yields one follow-up pass"
            );
        }
    });
}
