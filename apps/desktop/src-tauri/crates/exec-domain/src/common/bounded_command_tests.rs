use super::*;

fn helper_name() -> String {
    format!(
        "{}::naturally_closing_descendant_helper",
        module_path!().split_once("::").unwrap().1
    )
}

#[test]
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
