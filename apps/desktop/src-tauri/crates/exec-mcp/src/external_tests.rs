use super::*;
use std::time::Instant;

fn args(list: &[&str]) -> Vec<OsString> {
    list.iter().map(OsString::from).collect()
}
const GOOD: [&str; 6] = [
    "--connection",
    "c_1",
    "--workspace",
    "/tmp/w",
    "--toolsets",
    "browser,canvas",
];

#[test]
fn no_external_flags_means_ordinary_startup() {
    assert_eq!(parse(&args(&[])), Ok(None));
    assert!(parse(&args(&["--canvas-only"])).unwrap().is_none());
}

#[test]
fn strict_arguments_parse() {
    let mut list = GOOD.to_vec();
    list.push("--read-only");
    let parsed = parse(&args(&list)).unwrap().unwrap();
    assert_eq!(parsed.toolsets, ["browser", "canvas"]);
    assert!(parsed.read_only);
    assert_eq!(parsed.workspace_path, "/tmp/w");
}

#[test]
fn malformed_arguments_are_refused() {
    let with = |extra: &[&str]| {
        let mut list = GOOD.to_vec();
        list.extend_from_slice(extra);
        args(&list)
    };
    for bad in [
        args(&["--connection", "c"]),
        args(&[
            "--connection",
            "c",
            "--workspace",
            "rel",
            "--toolsets",
            "browser",
        ]),
        args(&[
            "--connection",
            "c",
            "--workspace",
            "/w",
            "--toolsets",
            "browser,,canvas",
        ]),
        args(&[
            "--connection",
            "c",
            "--workspace",
            "/w",
            "--toolsets",
            "browser,browser",
        ]),
        args(&[
            "--connection",
            "c.d",
            "--workspace",
            "/w",
            "--toolsets",
            "browser",
        ]),
        args(&[
            "--connection",
            "c",
            "--workspace",
            "/w",
            "--toolsets",
            "bogus",
        ]),
        args(&[
            "--connection",
            "c d",
            "--workspace",
            "/w",
            "--toolsets",
            "browser",
        ]),
        args(&["--connection", "c", "--workspace", "/w", "--toolsets"]),
        with(&["--read-only", "--read-only"]),
        with(&["--connection", "d"]),
        with(&["--canvas-only"]),
        with(&["extra"]),
    ] {
        assert!(parse(&bad).is_err(), "{bad:?}");
    }
}

struct Fake(Option<&'static str>, Duration);
impl CredentialStore for Fake {
    fn read(&self, _: &str) -> Result<String, CredentialFailure> {
        std::thread::sleep(self.1);
        self.0.map(str::to_owned).ok_or(CredentialFailure::Missing)
    }
}
fn mode(store: Fake) -> ExternalMode {
    ExternalMode::new(parse(&args(&GOOD)).unwrap().unwrap(), Arc::new(store))
}

#[test]
fn credential_reads_fail_closed() {
    assert_eq!(
        mode(Fake(Some("s3cret"), Duration::ZERO)).credential(),
        Ok("s3cret".into())
    );
    assert_eq!(
        mode(Fake(None, Duration::ZERO)).credential(),
        Err(CredentialFailure::Missing)
    );
    assert_eq!(
        mode(Fake(Some("bad secret"), Duration::ZERO)).credential(),
        Err(CredentialFailure::Invalid)
    );
    let start = Instant::now();
    assert_eq!(
        mode(Fake(Some("late"), Duration::from_secs(6))).credential(),
        Err(CredentialFailure::Timeout)
    );
    assert!(start.elapsed() < Duration::from_secs(5));
}

#[test]
fn a_failed_credential_read_is_retried_but_a_successful_one_is_remembered() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    struct Flaky(AtomicUsize);
    impl CredentialStore for Flaky {
        fn read(&self, _: &str) -> Result<String, CredentialFailure> {
            match self.0.fetch_add(1, Ordering::SeqCst) {
                0 => Err(CredentialFailure::Denied),
                _ => Ok("credential".into()),
            }
        }
    }
    let store = Arc::new(Flaky(AtomicUsize::new(0)));
    let mode = ExternalMode::new(parse(&args(&GOOD)).unwrap().unwrap(), store.clone());
    assert_eq!(mode.credential(), Err(CredentialFailure::Denied));
    assert_eq!(mode.clone().credential(), Ok("credential".into()));
    assert_eq!(mode.credential(), Ok("credential".into()));
    assert_eq!(store.0.load(Ordering::SeqCst), 2);
}

#[test]
fn a_blocked_credential_read_is_never_joined_by_a_second_reader() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    struct Blocked(AtomicUsize);
    impl CredentialStore for Blocked {
        fn read(&self, _: &str) -> Result<String, CredentialFailure> {
            self.0.fetch_add(1, Ordering::SeqCst);
            std::thread::sleep(Duration::from_secs(6));
            Err(CredentialFailure::Missing)
        }
    }
    let store = Arc::new(Blocked(AtomicUsize::new(0)));
    let mode = ExternalMode::new(parse(&args(&GOOD)).unwrap().unwrap(), store.clone());
    assert_eq!(mode.credential(), Err(CredentialFailure::Timeout));
    let retry = Instant::now();
    assert_eq!(mode.credential(), Err(CredentialFailure::Timeout));
    assert!(retry.elapsed() < Duration::from_secs(1));
    assert_eq!(store.0.load(Ordering::SeqCst), 1);
}

#[test]
fn credential_preflight_finishes_before_opening_the_hub_socket() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    struct Counting(AtomicUsize);
    impl CredentialStore for Counting {
        fn read(&self, _: &str) -> Result<String, CredentialFailure> {
            self.0.fetch_add(1, Ordering::SeqCst);
            Ok("credential".into())
        }
    }
    let store = Arc::new(Counting(AtomicUsize::new(0)));
    let mode = crate::mode::RelayMode::External(ExternalMode::new(
        parse(&args(&GOOD)).unwrap().unwrap(),
        store.clone(),
    ));
    let missing =
        std::env::temp_dir().join(format!("exec-mcp-missing-{}.sock", std::process::id()));
    let output = crate::output::Output::new(std::io::sink());
    assert!(crate::link::Link::open(
        &missing,
        &output,
        &mode,
        Instant::now() + Duration::from_secs(10)
    )
    .is_err());
    assert_eq!(store.0.load(Ordering::SeqCst), 1);
}

#[test]
fn unavailable_credential_reports_a_safe_reason_before_socket_access() {
    let mode = crate::mode::RelayMode::External(mode(Fake(None, Duration::ZERO)));
    let output = crate::output::Output::new(std::io::sink());
    let result = crate::link::Link::open(
        std::path::Path::new("/missing-mcp.sock"),
        &output,
        &mode,
        Instant::now() + Duration::from_secs(10),
    );
    let Err(crate::link::Refusal::Rejected(error)) = result else {
        panic!("credential failure must be explicit")
    };
    assert_eq!(
        error.details,
        Some(serde_json::json!({"reason":"credential_missing"}))
    );
}

#[cfg(target_os = "macos")]
#[test]
fn macos_approval_errors_are_classified_without_platform_text() {
    for code in [-25308, -25293, -128] {
        let error = keyring::Error::PlatformFailure(Box::new(
            security_framework::base::Error::from_code(code),
        ));
        assert_eq!(store_failure(error), CredentialFailure::Denied);
    }
    assert_eq!(
        store_failure(keyring::Error::NoEntry),
        CredentialFailure::Missing
    );
}
