//! Evidence, not a gate: what the memory service costs as a child process and when hosted in this
//! process (`EXEC_OPT_MEMORYD_INPROC`). Run by hand:
//! `cargo test -p exec-daemon --test memoryd_footprint -- --ignored --nocapture`.
//! Sizes come from `footprint` (phys_footprint) and `ps` (RSS), reported separately, never summed.
//! Debug builds are larger than a shipped build; compare the two columns, not the absolute values.

use std::process::{Command, Stdio};
use std::time::Duration;

fn sizes(pid: u32) -> (u64, u64) {
    let ps = Command::new("ps")
        .args(["-o", "rss=", "-p", &pid.to_string()])
        .output()
        .unwrap();
    let rss_kib: u64 = String::from_utf8_lossy(&ps.stdout)
        .trim()
        .parse()
        .unwrap_or(0);
    let fp = Command::new("footprint")
        .args(["-p", &pid.to_string(), "--format", "bytes"])
        .output()
        .unwrap();
    let text = String::from_utf8_lossy(&fp.stdout).to_string();
    // "bash [123]: 64-bit    Footprint: 1196320 B (16384 bytes per page)"
    let phys = text
        .lines()
        .find_map(|line| line.split("Footprint: ").nth(1))
        .and_then(|rest| {
            rest.split_whitespace()
                .next()
                .and_then(|n| n.parse::<u64>().ok())
        })
        .unwrap_or(0);
    (phys, rss_kib * 1024)
}

fn mib(bytes: u64) -> f64 {
    bytes as f64 / (1024.0 * 1024.0)
}

fn fixture(tag: &str) -> std::path::PathBuf {
    let root = std::path::PathBuf::from("/tmp").join(format!("fp-{tag}-{}", std::process::id()));
    std::fs::create_dir_all(root.join("home")).unwrap();
    root
}

#[test]
#[ignore = "measurement, run by hand"]
fn child_process_versus_in_process_idle_footprint() {
    let binary =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/debug/exec-memoryd");
    assert!(binary.exists(), "build exec-memoryd first");

    // Child process: its own footprint, plus nothing added to this process.
    let root = fixture("child");
    let mut child = Command::new(&binary)
        .args([
            "--data-dir",
            root.join("memory").to_str().unwrap(),
            "--notes-root",
        ])
        .arg(root.join("notes"))
        .args(["--home-dir"])
        .arg(root.join("home"))
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    std::thread::sleep(Duration::from_secs(8));
    let (child_phys, child_rss) = sizes(child.id());
    let _ = child.kill();
    let _ = child.wait();

    // In-process: how much this process grows when it hosts the service.
    let me = std::process::id();
    let root = fixture("inproc");
    std::env::set_var("HOME", root.join("home"));
    let (before_phys, before_rss) = sizes(me);
    let mut config = exec_memoryd::MemoryConfig::new(root.join("memory"));
    config.notes_root = root.join("notes");
    config.home_dir = Some(root.join("home"));
    let service = exec_memoryd::MemoryService::new(config);
    let shutdown = service.shutdown_coordinator().clone();
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    let handle = runtime.spawn(async move {
        let _ = service.run().await;
    });
    std::thread::sleep(Duration::from_secs(8));
    let (after_phys, after_rss) = sizes(me);
    shutdown.shutdown();
    runtime.block_on(async {
        let _ = handle.await;
    });

    println!(
        "child process   : phys_footprint {:.1} MiB   RSS {:.1} MiB",
        mib(child_phys),
        mib(child_rss)
    );
    println!(
        "in-process delta: phys_footprint {:+.1} MiB   RSS {:+.1} MiB",
        mib(after_phys) - mib(before_phys),
        mib(after_rss) - mib(before_rss)
    );
}
