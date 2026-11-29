//! Boot-time cleanup of stale `exec-sbx-*` Rootless Podman containers.

use std::process::Command;
use std::time::Duration;

use exec_domain::common::bounded_command::run_bounded;

const PODMAN_RM_TIMEOUT: Duration = Duration::from_secs(15);

pub fn sweep_stale_containers() {
    let mut ls = Command::new("podman");
    ls.args([
        "ps",
        "-a",
        "--filter",
        "name=^exec-sbx-",
        "--format",
        "{{.Names}}",
    ]);
    let Ok(out) = run_bounded(ls, Duration::from_secs(5), 64 * 1024) else {
        return;
    };
    if !out.is_success() {
        return;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut count = 0usize;
    for name in text
        .lines()
        .map(str::trim)
        .filter(|n| n.starts_with("exec-sbx-"))
    {
        let mut rm = Command::new("podman");
        rm.args(["rm", "-f", "-t", "0", name]);
        let _ = run_bounded(rm, PODMAN_RM_TIMEOUT, 16 * 1024);
        count += 1;
    }
    if count > 0 {
        tracing::info!(
            target: "sandbox",
            removed_count = count,
            "swept stale sandbox containers on boot"
        );
    }
}
