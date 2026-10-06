//! Regression fixtures own only descendants that release inherited pipes naturally.
use super::*;

fn helper_arguments() -> [String; 3] {
    [
        "--exact".into(),
        format!("{}::naturally_closing_descendant_helper", module_path!().split_once("::").unwrap().1),
        "--nocapture".into(),
    ]
}

#[test]
fn naturally_closing_descendant_helper() {
    // A regular full-suite run has no subprocess effects. Only an exact child
    // invocation runs this fixture, so no global environment setting is needed.
    let exact = std::env::args().any(|argument| argument == "--exact");
    let selected = std::env::args().any(|argument| {
        argument == format!("{}::naturally_closing_descendant_helper", module_path!().split_once("::").unwrap().1)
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
