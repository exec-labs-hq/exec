use super::*;

const ENGINE: &str = "1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c";

/// A host that answers every request and reports `idle` for `host.evict` after `delay_ms`.
fn bridge(idle: bool, delay_ms: u32) -> Arc<HostBridge> {
    let script = format!(
        r#"
const out=o=>process.stdout.write(JSON.stringify(o)+'\n');
out({{t:'ready',v:1,engine:'{ENGINE}',pid:process.pid}});
let input='';
process.stdin.on('data',chunk=>{{
  input+=chunk; let end;
  while((end=input.indexOf('\n'))>=0){{
    const f=JSON.parse(input.slice(0,end)); input=input.slice(end+1);
    if(f.t==='shutdown') process.exit(0);
    if(f.t==='ping') out({{t:'pong',n:f.n}});
    if(f.t==='req'){{
      const value=f.op==='host.evict'?{{idle:{idle}}}:{{}};
      setTimeout(()=>out({{t:'res',id:f.id,ok:true,value}}),f.op==='host.evict'?{delay_ms}:0);
    }}
  }}
}});
setInterval(()=>{{}},1000);
"#
    );
    let launch = Launch {
        program: crate::studio::host::paths::resolve().unwrap().program,
        arguments: vec!["-e".into(), script.into()],
        directory: std::env::temp_dir(),
    };
    HostBridge::new(Ok(launch), 1, Arc::new(|_, _| {}))
}

async fn stop(host: &Arc<HostBridge>) {
    host.fence(2, true);
    host.shutdown(Duration::from_secs(2)).await;
}

#[tokio::test]
async fn a_quiet_host_that_reports_idle_stops_and_is_not_respawned_by_health() {
    let host = bridge(true, 0);
    let first = host.ensure(1, Deadline::command()).await.unwrap();
    assert_eq!(host.phase(), Phase::Ready);
    assert!(host.retire_if_quiet(Duration::ZERO).await);
    assert!(first.has_exited(), "the stop must wait for confirmed exit");
    assert_eq!(host.phase(), Phase::Idle);
    assert!(!host.desired.load(Ordering::Acquire));
    assert!(!host.has_started());
    tokio::time::sleep(Duration::from_millis(2300)).await;
    assert_eq!(
        host.phase(),
        Phase::Idle,
        "health must not respawn an idle stop"
    );
    assert_eq!(host.generation(), first.generation);
    stop(&host).await;
}

#[tokio::test]
async fn the_next_request_boots_a_fresh_generation_without_counting_a_failure() {
    let host = bridge(true, 0);
    let first = host.ensure(1, Deadline::command()).await.unwrap();
    assert!(host.retire_if_quiet(Duration::ZERO).await);
    let value = host
        .call(1, "echo", json!({}), Deadline::command())
        .await
        .unwrap();
    assert_eq!(value, json!({}));
    let second = host.capture_current().unwrap();
    assert!(second.generation > first.generation);
    assert!(host.desired.load(Ordering::Acquire));
    assert_eq!(host.retry.lock().unwrap().failures, 0);
    stop(&host).await;
}

#[tokio::test]
async fn a_host_that_still_holds_work_keeps_running() {
    let host = bridge(false, 0);
    let first = host.ensure(1, Deadline::command()).await.unwrap();
    assert!(!host.retire_if_quiet(Duration::ZERO).await);
    assert!(!first.has_exited());
    assert_eq!(host.phase(), Phase::Ready);
    assert!(host.desired.load(Ordering::Acquire));
    stop(&host).await;
}

#[tokio::test]
async fn an_admitted_request_blocks_the_stop() {
    let host = bridge(true, 0);
    host.ensure(1, Deadline::command()).await.unwrap();
    let lease = host.idle.lease();
    assert!(!host.retire_if_quiet(Duration::ZERO).await);
    assert_eq!(host.phase(), Phase::Ready);
    drop(lease);
    assert!(!host.idle.quiet_for(Duration::from_secs(60)));
    stop(&host).await;
}

#[tokio::test]
async fn a_request_arriving_mid_stop_waits_and_boots_a_fresh_host() {
    let host = bridge(true, 300);
    let first = host.ensure(1, Deadline::command()).await.unwrap();
    let retiring = host.clone();
    let retire = tokio::spawn(async move { retiring.retire_if_quiet(Duration::ZERO).await });
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(host.phase(), Phase::StoppingForIdle);
    let value = host
        .call(1, "echo", json!({"late":true}), Deadline::command())
        .await
        .unwrap();
    assert_eq!(value, json!({}));
    assert!(retire.await.unwrap());
    assert!(first.has_exited());
    let second = host.capture_current().unwrap();
    assert!(second.generation > first.generation && second.is_ready());
    assert!(
        host.desired.load(Ordering::Acquire),
        "the waiting caller keeps it monitored"
    );
    stop(&host).await;
}

#[test]
fn quiet_requires_no_lease_and_elapsed_time() {
    let tracker = Tracker::new();
    assert!(tracker.quiet_for(Duration::ZERO));
    assert!(!tracker.quiet_for(Duration::from_secs(60)));
    let lease = tracker.lease();
    assert!(!tracker.quiet_for(Duration::ZERO));
    drop(lease);
    assert!(tracker.quiet_for(Duration::ZERO));
}

#[tokio::test]
async fn ensure_after_long_idle_refreshes_activity_so_fresh_host_is_not_killed() {
    let host = bridge(true, 0);
    *host.idle.last_active.lock().unwrap() = Instant::now() - IDLE_AFTER - Duration::from_secs(5);
    assert!(host.idle.quiet_for(IDLE_AFTER));
    let first = host.ensure(1, Deadline::command()).await.unwrap();
    assert!(
        !host.retire_if_quiet(IDLE_AFTER).await,
        "ensure/startup must refresh last_active so a freshly booted host survives idle check"
    );
    assert!(!first.has_exited());
    assert_eq!(host.phase(), Phase::Ready);

    let lease = host.lease();
    *host.idle.last_active.lock().unwrap() = Instant::now() - IDLE_AFTER - Duration::from_secs(5);
    assert!(
        !host.retire_if_quiet(IDLE_AFTER).await,
        "holding host.lease() outside HostBridge::call must block idle retirement"
    );
    assert!(!first.has_exited());
    drop(lease);
    assert!(
        !host.idle.quiet_for(IDLE_AFTER),
        "dropping host.lease() must refresh last_active"
    );

    let owned = host.owned_lease();
    *host.idle.last_active.lock().unwrap() = Instant::now() - IDLE_AFTER - Duration::from_secs(5);
    assert!(!host.retire_if_quiet(IDLE_AFTER).await);
    drop(owned);
    assert!(!host.idle.quiet_for(IDLE_AFTER));
    stop(&host).await;
}

#[tokio::test]
async fn evict_deadline_is_bounded_to_three_seconds_and_leaves_slow_host_alive() {
    assert_eq!(EVICT_DEADLINE, Duration::from_secs(3));
    let host = bridge(true, 3_400);
    let first = host.ensure(1, Deadline::command()).await.unwrap();
    let started = Instant::now();
    assert!(
        !host.retire_if_quiet(Duration::ZERO).await,
        "an unresponsive host.evict must abort opportunistic retirement"
    );
    assert!(
        started.elapsed() < Duration::from_millis(3_350),
        "boot lock must release near the 3s evict deadline"
    );
    assert!(
        !first.has_exited() && first.is_ready(),
        "opportunistic evict timeout must not kill a busy host"
    );
    tokio::time::sleep(Duration::from_millis(300)).await;
    let value = host
        .call(1, "echo", json!({}), Deadline::command())
        .await
        .unwrap();
    assert_eq!(value, json!({}));
    assert_eq!(host.generation(), first.generation);
    stop(&host).await;
}
