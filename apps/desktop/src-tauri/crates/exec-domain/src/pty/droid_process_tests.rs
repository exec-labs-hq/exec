use super::*;
use std::path::Path;
fn valid() -> Vec<Vec<u8>> {
    [
        "droid",
        "exec",
        "--input-format",
        "stream-jsonrpc",
        "--output-format",
        "stream-jsonrpc",
    ]
    .into_iter()
    .map(|value| value.as_bytes().to_vec())
    .collect()
}
#[test]
fn only_the_immediate_same_executable_droid_exec_worker_matches() {
    let path = Path::new("/installed/droid");
    assert!(matches_worker(42, 42, path, path, &valid()));
    assert!(!matches_worker(43, 42, path, path, &valid()));
    assert!(!matches_worker(
        42,
        42,
        Path::new("/other/droid"),
        path,
        &valid()
    ));
    for role in ["", "resume", "mcp", "daemon"] {
        let mut args = valid();
        args[1] = role.as_bytes().to_vec();
        assert!(!matches_worker(42, 42, path, path, &args));
    }
    let mut args = valid();
    args.extend([b"--extra".to_vec(), b"allowed".to_vec()]);
    assert!(matches_worker(42, 42, path, path, &args));
}
#[test]
fn both_exact_format_pairs_are_required_without_conflicting_duplicates() {
    let path = Path::new("/installed/droid");
    for index in [3, 5] {
        let mut args = valid();
        args[index] = b"json".to_vec();
        assert!(!matches_worker(1, 1, path, path, &args));
    }
    for flag in ["--input-format", "--output-format"] {
        let mut args = valid();
        args.extend([flag.as_bytes().to_vec(), b"stream-jsonrpc".to_vec()]);
        assert!(!matches_worker(1, 1, path, path, &args));
        let mut args = valid();
        args.push(format!("{flag}=stream-jsonrpc").into_bytes());
        assert!(!matches_worker(1, 1, path, path, &args));
    }
    assert!(!matches_worker(1, 1, path, path, &valid()[..5]));
    let mut positional = valid();
    positional.insert(2, b"--".to_vec());
    assert!(!matches_worker(1, 1, path, path, &positional));
}
#[test]
fn mac_argument_frame_respects_argc_padding_empty_args_and_environment_boundary() {
    let mut args = valid();
    args.push(vec![]);
    let mut raw = (args.len() as i32).to_ne_bytes().to_vec();
    raw.extend_from_slice(b"/installed/droid\0\0\0");
    for arg in &args {
        raw.extend(arg);
        raw.push(0);
    }
    raw.extend_from_slice(b"ENV_MUST_NOT_BECOME_ARG=value\0");
    assert_eq!(mac_arguments(&raw).unwrap(), args);
    for bad in [
        vec![],
        vec![0; 4],
        vec![0; MAX_ARGUMENT_BYTES + 1],
        raw[..raw.len() - 40].to_vec(),
    ] {
        assert!(mac_arguments(&bad).is_none());
    }
}
#[test]
fn current_process_is_never_accepted_as_its_own_worker() {
    let leader = ProcessIdentity::capture(std::process::id()).unwrap();
    assert!(verified_worker(std::process::id(), leader).is_none());
    assert!(verified_worker(u32::MAX, leader).is_none());
}
