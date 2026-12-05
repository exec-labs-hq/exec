use super::*;

#[test]
fn missing_locations_yield_nothing() {
    assert!(collect(&Sources::default()).0.is_empty());
}

#[test]
fn checks_owned_log_names() {
    assert!(owned_log("exec-app.2026-12-05.log"));
    assert!(owned_log("exec-harness-host.2026-12-05.log"));
    assert!(!owned_log("exec-foreign.2026-12-05.log"));
    assert!(!owned_log("exec-app.private.log"));
    assert!(!owned_log("exec-app.2026-02-30.log"));
}

#[test]
fn distinguishes_exec_process_names() {
    assert!(os_report("Exec-2026-12-05-103128.ips"));
    assert!(os_report("execd_2026-12-05-103128_device.crash"));
    assert!(os_report("exec-mcp-2026-12-05.ips"));
    assert!(!os_report("Executor-2026-12-05.ips"));
    assert!(!os_report("Exec-update-2026-12-05.ips"));
    assert!(!os_report("Exec-2026-12-05.txt"));
}
