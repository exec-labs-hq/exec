use super::*;

fn helper_name() -> String {
    format!(
        "{}::naturally_closing_descendant_helper",
        module_path!().split_once("::").unwrap().1
    )
}

#[test]
#[allow(clippy::zombie_processes)] // Deliberately exits before this bounded fixture child.
fn naturally_closing_descendant_helper() {
    let exact = std::env::args().any(|argument| argument == "--exact");
    let selected = std::env::args().any(|argument| argument == helper_name());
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
    let mut command = Command::new(std::env::current_exe().unwrap());
    command.args(["--exact", &helper_name(), "--nocapture"]);
    let started = Instant::now();
    let result = run_bounded(command, Duration::from_millis(100), 1024).unwrap();
    let elapsed = started.elapsed();
    // The helper's descendant exits naturally even if a regression assertion fails.
    std::thread::sleep(Duration::from_millis(2100));
    assert!(result.timed_out, "{result:?}");
    assert!(!result.is_success());
    assert!(elapsed < Duration::from_millis(700), "{elapsed:?}");
}

#[test]
fn ordinary_output_and_failure_keep_the_existing_semantics() {
    let mut command = Command::new("/usr/bin/printf");
    command.arg("hello");
    let output = run_bounded(command, Duration::from_secs(2), 3).unwrap();
    assert!(output.is_success());
    assert_eq!(output.stdout, b"hel");
    assert!(output.truncated);
    let output = run_bounded(Command::new("/usr/bin/false"), Duration::from_secs(2), 3).unwrap();
    assert!(!output.is_success());
    assert!(!output.timed_out);
    assert_eq!(output.exit_code, Some(1));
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
fn continuous_output_cannot_starve_the_deadline_or_grow_past_the_caps() {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command.args(["--exact", &chatty_helper_name(), "--nocapture"]);
    let started = Instant::now();
    let output = run_bounded(command, Duration::from_millis(100), 32).unwrap();
    assert!(output.timed_out);
    assert!(started.elapsed() < Duration::from_millis(700));
    assert_eq!(output.stdout.len(), 32);
    assert_eq!(output.stderr.len(), 32);
    assert!(output.truncated);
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
fn timeout_stops_retained_descendants_before_their_delayed_file_effect() {
    let executable = std::env::current_exe().unwrap();
    let _ = std::fs::remove_file(executable.with_extension("exec-process-test-marker"));
    let _ = std::fs::remove_file(executable.with_extension("exec-process-test-ready"));
    let mut command = Command::new(&executable);
    command.args([
        "--exact",
        &marker_helper_name("marker_parent_helper"),
        "--nocapture",
    ]);
    let result = run_bounded(command, Duration::from_millis(500), 1024).unwrap();
    std::thread::sleep(Duration::from_millis(2100));
    assert!(result.timed_out);
    let ready = executable
        .with_extension("exec-process-test-ready")
        .exists();
    let mutated = executable
        .with_extension("exec-process-test-marker")
        .exists();
    let _ = std::fs::remove_file(executable.with_extension("exec-process-test-marker"));
    let _ = std::fs::remove_file(executable.with_extension("exec-process-test-ready"));
    assert!(ready, "fixture parent never started");
    assert!(!mutated, "owned descendant kept running after timeout");
}
