use std::io::{BufRead, BufReader, Write};
use std::sync::mpsc;

use super::*;

struct Fixture {
    launch: Launch,
}
impl Fixture {
    fn new(script: &str) -> Self {
        Self {
            launch: Launch {
                program: super::super::paths::resolve().unwrap().program,
                arguments: vec!["-e".into(), script.into()],
                directory: std::env::temp_dir(),
            },
        }
    }
}
/// The fixture retains the exact Child; it never signals a numeric process group.
struct Member(Option<Child>);
impl Member {
    fn new(program: &std::path::Path, group: u32) -> Self {
        use std::os::unix::process::CommandExt;
        let child = Command::new(program)
            .args(["-e", "setInterval(()=>{},1000)"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(group as i32)
            .spawn()
            .unwrap();
        Self(Some(child))
    }

    async fn observed_exit(&self, duration: Duration) -> bool {
        let until = Instant::now() + duration;
        loop {
            if observe_exit(self.0.as_ref().unwrap()).unwrap() {
                return true;
            }
            if Instant::now() >= until {
                return false;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    fn reap(&mut self, stop: bool) {
        // Disarm Drop before exact reaping. Child::kill uses this unreaped Child.
        if let Some(mut child) = self.0.take() {
            if stop {
                let _ = child.kill();
            }
            child.wait().unwrap();
        }
    }
}
impl Drop for Member {
    fn drop(&mut self) {
        self.reap(true);
    }
}

#[tokio::test]
async fn a_naturally_exited_leader_does_not_leave_its_owned_descendant_running() {
    let fixture = Fixture::new(
        r#"
process.stdout.write('ready\n');
process.stdin.once('data',()=>process.exit(0));
"#,
    );
    let (process, mut stdin, stdout) = Process::spawn(&fixture.launch).unwrap();
    tauri::async_runtime::spawn_blocking(move || {
        let mut line = String::new();
        BufReader::new(stdout).read_line(&mut line).unwrap();
        assert_eq!(line, "ready\n");
    })
    .await
    .unwrap();
    let mut descendant = Member::new(&fixture.launch.program, process.pid);
    stdin.write_all(b"exit\n").unwrap();
    let stopped = descendant.observed_exit(Duration::from_secs(3)).await;
    // Physically clean the broken baseline before its runtime RED assertion.
    descendant.reap(!stopped);
    process.wait(Duration::from_secs(3)).await;
    assert!(stopped, "the naturally exited leader must stop its group");
    assert!(process.has_exited());
    assert!(!group_alive(process.pid));
}

#[tokio::test]
async fn uncertain_wait_keeps_ownership_until_the_same_child_is_confirmed_reaped() {
    let fixture = Fixture::new("setInterval(()=>{},1000)");
    let (observed_tx, observed_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    // The guard releases a blocked injected observation even if an assertion fails.
    struct Release(Option<mpsc::Sender<()>>);
    impl Drop for Release {
        fn drop(&mut self) {
            if let Some(tx) = self.0.take() {
                let _ = tx.send(());
            }
        }
    }
    let mut release = Release(Some(release_tx));
    let program = fixture.launch.program.clone();
    let mut first = true;
    let mut released = false;
    let (process, _stdin, _stdout) = Process::spawn_with_poll(&fixture.launch, move |child| {
        if first {
            first = false;
            // Admit the actual owned group member before the injected error.
            observed_tx.send(Member::new(&program, child.id())).unwrap();
            return Err(std::io::Error::from(std::io::ErrorKind::Other));
        }
        if !released {
            release_rx.recv().unwrap();
            released = true;
        }
        observe_exit(child)
    })
    .unwrap();
    let mut member = tauri::async_runtime::spawn_blocking(move || {
        observed_rx.recv_timeout(Duration::from_secs(2)).unwrap()
    })
    .await
    .unwrap();
    process.wait(Duration::from_millis(100)).await;
    let released_early = process.has_exited();
    process.stop(Instant::now());
    let _ = release.0.take().unwrap().send(());
    member.reap(true);
    process.wait(Duration::from_secs(3)).await;
    assert!(
        process.has_exited(),
        "fixture must clean the exact child before RED"
    );
    assert!(
        !released_early,
        "a failed observation must retain the captured owner"
    );
}

#[test]
fn natural_exit_and_failure_drop_retire_numeric_signals_before_exact_reap() {
    for natural in [true, false] {
        use std::os::unix::process::CommandExt;
        let fixture = Fixture::new(
            "process.stdout.write('ready\\n');process.stdin.once('data',()=>process.exit(0))",
        );
        let mut child = Command::new(&fixture.launch.program)
            .args(&fixture.launch.arguments)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .process_group(0)
            .spawn()
            .unwrap();
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        assert_eq!(line, "ready\n");
        let member = Arc::new(Mutex::new(Some(Member::new(
            &fixture.launch.program,
            child.id(),
        ))));
        if natural {
            child.stdin.take().unwrap().write_all(b"exit\n").unwrap();
            let until = Instant::now() + Duration::from_secs(2);
            while !observe_exit(&child).unwrap() {
                assert!(Instant::now() < until);
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        let records = Arc::new(Mutex::new(Vec::new()));
        let captured = records.clone();
        let cleanup = member.clone();
        let observer: ExitObserver = Arc::new(move |point, child, guard| {
            let status = observe_exit(child).map_err(|error| error.raw_os_error());
            captured.lock().unwrap().push((point, guard, status));
            if point == ExitPoint::BeforeGroupObservation {
                // Reap our exact killed member so read-only group absence is observable.
                if let Some(mut member) = cleanup.lock().unwrap().take() {
                    member.reap(true);
                }
            }
        });
        let mut owned = OwnedChild {
            guard: Some(ChildProcessRegistry::global().track_group(child.id())),
            child,
            reaped: false,
            signal: None,
            finished: false,
            observer: Some(observer),
        };
        if natural {
            owned.reap(|| false, observe_exit);
        }
        drop(owned); // Also covers failure cleanup through the real Drop path.
        let records = records.lock().unwrap();
        assert_eq!(
            records
                .iter()
                .filter(|(point, _, _)| *point == ExitPoint::BeforeGroupSignal)
                .count(),
            1
        );
        let signal = records
            .iter()
            .position(|(point, _, _)| *point == ExitPoint::BeforeGroupSignal)
            .unwrap();
        let reap = records
            .iter()
            .position(|(point, _, _)| *point == ExitPoint::BeforeReap)
            .unwrap();
        let after = records
            .iter()
            .position(|(point, _, _)| *point == ExitPoint::AfterReap)
            .unwrap();
        assert!(signal < reap && reap < after);
        assert!(
            records[signal].1,
            "numeric signal retains the exact unreaped leader guard"
        );
        assert_eq!(records[reap], (ExitPoint::BeforeReap, false, Ok(true)));
        assert_eq!(
            records[after],
            (ExitPoint::AfterReap, false, Err(Some(libc::ECHILD)))
        );
        assert!(records[after + 1..]
            .iter()
            .all(|(point, guard, _)| *point == ExitPoint::BeforeGroupObservation && !guard));
        assert!(member.lock().unwrap().is_none());
    }
}
