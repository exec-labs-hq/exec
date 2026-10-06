//! Regression fixtures own only descendants that release inherited pipes naturally.
use super::*;

fn helper_arguments() -> [String; 3] {
    [
        "--exact".into(),
        format!(
            "{}::naturally_closing_descendant_helper",
            module_path!().split_once("::").unwrap().1
        ),
        "--nocapture".into(),
    ]
}

#[test]
#[allow(clippy::zombie_processes)] // Deliberately exits before this bounded fixture child.
fn naturally_closing_descendant_helper() {
    // A regular full-suite run has no subprocess effects. Only an exact child
    // invocation runs this fixture, so no global environment setting is needed.
    let exact = std::env::args().any(|argument| argument == "--exact");
    let selected = std::env::args().any(|argument| {
        argument
            == format!(
                "{}::naturally_closing_descendant_helper",
                module_path!().split_once("::").unwrap().1
            )
    });
    if !exact || !selected {
        return;
    }
    let _descendant = Command::new("/bin/sleep")
        .arg("2")
        .stdin(Stdio::null())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .spawn()
        .expect("owned two-second pipe holder");
}

#[test]
fn exited_child_cannot_extend_the_output_deadline() {
    let started = Instant::now();
    let executable = std::env::current_exe().unwrap();
    let result = run_program(
        executable.to_str().unwrap(),
        None,
        &helper_arguments(),
        Duration::from_millis(100),
        &CancelToken::default(),
    );
    let elapsed = started.elapsed();
    // Always let the owned descendant exit before any assertion can panic.
    thread::sleep(Duration::from_millis(2100));
    assert_eq!(result, Err(RunError::TimedOut));
    assert!(elapsed < Duration::from_millis(700), "{elapsed:?}");
}

#[test]
fn cancellation_interrupts_output_after_the_child_exits() {
    let cancel = CancelToken::default();
    let signal = cancel.clone();
    let cancellation = thread::spawn(move || {
        thread::sleep(Duration::from_millis(100));
        signal.cancel();
    });
    let started = Instant::now();
    let executable = std::env::current_exe().unwrap();
    let result = run_program(
        executable.to_str().unwrap(),
        None,
        &helper_arguments(),
        Duration::from_secs(5),
        &cancel,
    );
    let elapsed = started.elapsed();
    cancellation.join().unwrap();
    thread::sleep(Duration::from_millis(2100));
    assert_eq!(result, Err(RunError::Cancelled));
    assert!(elapsed < Duration::from_millis(700), "{elapsed:?}");
}

fn chatty_helper_name() -> String {
    format!(
        "{}::continuously_writing_helper",
        module_path!().split_once("::").unwrap().1
    )
}

#[test]
fn continuously_writing_helper() {
    use std::io::Write;
    if !std::env::args().any(|argument| argument == "--exact")
        || !std::env::args().any(|argument| argument == chatty_helper_name())
    {
        return;
    }
    let end = Instant::now() + Duration::from_secs(2);
    let buffer = [b'x'; 4096];
    while Instant::now() < end {
        if std::io::stdout().write_all(&buffer).is_err()
            || std::io::stderr().write_all(&buffer).is_err()
        {
            return;
        }
    }
}

#[test]
fn continuous_output_cannot_starve_cancellation() {
    let cancel = CancelToken::default();
    let signal = cancel.clone();
    let cancellation = thread::spawn(move || {
        thread::sleep(Duration::from_millis(100));
        signal.cancel();
    });
    let executable = std::env::current_exe().unwrap();
    let args = [
        "--exact".to_string(),
        chatty_helper_name(),
        "--nocapture".to_string(),
    ];
    let started = Instant::now();
    let result = run_program(
        executable.to_str().unwrap(),
        None,
        &args,
        Duration::from_secs(5),
        &cancel,
    );
    cancellation.join().unwrap();
    assert_eq!(result, Err(RunError::Cancelled));
    assert!(started.elapsed() < Duration::from_millis(700));
}

fn marker_helper_name(leaf: &str) -> String {
    format!("{}::{leaf}", module_path!().split_once("::").unwrap().1)
}
fn is_marker_helper(leaf: &str) -> bool {
    std::env::args().any(|argument| argument == "--exact")
        && std::env::args().any(|argument| argument == marker_helper_name(leaf))
}
#[test]
fn delayed_marker_helper() {
    if !is_marker_helper("delayed_marker_helper") {
        return;
    }
    std::thread::sleep(Duration::from_secs(2));
    std::fs::write(
        std::env::current_exe()
            .unwrap()
            .with_extension("exec-process-test-marker"),
        "effect",
    )
    .unwrap();
}
#[test]
#[allow(clippy::zombie_processes)] // Two owned, naturally bounded fixture descendants.
fn marker_parent_helper() {
    if !is_marker_helper("marker_parent_helper") {
        return;
    }
    let _descendant = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            &marker_helper_name("delayed_marker_helper"),
            "--nocapture",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    // This sibling keeps the pipes open without printing into a closed stream.
    let _pipe_holder = Command::new("/bin/sleep")
        .arg("2")
        .stdin(Stdio::null())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .spawn()
        .unwrap();
    std::fs::write(
        std::env::current_exe()
            .unwrap()
            .with_extension("exec-process-test-ready"),
        "ready",
    )
    .unwrap();
}

#[test]
fn cancellation_stops_retained_descendants_before_their_delayed_file_effect() {
    let executable = std::env::current_exe().unwrap();
    let _ = std::fs::remove_file(executable.with_extension("exec-process-test-marker"));
    let _ = std::fs::remove_file(executable.with_extension("exec-process-test-ready"));
    let cancel = CancelToken::default();
    let signal = cancel.clone();
    let ready = executable.with_extension("exec-process-test-ready");
    let cancellation = thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(1);
        while !ready.exists() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        thread::sleep(Duration::from_millis(50));
        signal.cancel();
    });
    let args = [
        "--exact".to_string(),
        marker_helper_name("marker_parent_helper"),
        "--nocapture".to_string(),
    ];
    let result = run_program(
        executable.to_str().unwrap(),
        None,
        &args,
        Duration::from_secs(5),
        &cancel,
    );
    cancellation.join().unwrap();
    thread::sleep(Duration::from_millis(2100));
    assert_eq!(result, Err(RunError::Cancelled));
    let ready = executable
        .with_extension("exec-process-test-ready")
        .exists();
    let mutated = executable
        .with_extension("exec-process-test-marker")
        .exists();
    let _ = std::fs::remove_file(executable.with_extension("exec-process-test-marker"));
    let _ = std::fs::remove_file(executable.with_extension("exec-process-test-ready"));
    assert!(ready, "fixture parent never started");
    assert!(!mutated, "owned descendant kept running after cancellation");
}
