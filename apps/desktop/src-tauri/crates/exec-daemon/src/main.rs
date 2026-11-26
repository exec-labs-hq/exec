//! Thin entry point. All logic lives in the library so clients can reuse it.

fn main() {
    exec_runtime_logging::init("daemon");
    let result = exec_daemon::run();
    if result.is_err() {
        tracing::error!(target: "execd", "daemon stopped with error");
    }
    exec_runtime_logging::shutdown();
    if result.is_err() {
        std::process::exit(1);
    }
}
