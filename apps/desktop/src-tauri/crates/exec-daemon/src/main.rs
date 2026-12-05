//! Thin entry point. All logic lives in the library so clients can reuse it.

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Some(code) = exec_daemon::mcp::launch_check::try_cli(&args) {
        std::process::exit(code);
    }
    let is_ssh_stdio = args.first().map(String::as_str) == Some("ssh-stdio");
    if !is_ssh_stdio {
        exec_runtime_logging::init("daemon");
    }
    if let Some(code) = exec_daemon::runner::try_dispatch_cli(&args) {
        if !is_ssh_stdio {
            exec_runtime_logging::shutdown();
        }
        std::process::exit(code);
    }
    let result = exec_daemon::run();
    if result.is_err() {
        tracing::error!(target: "execd", "daemon stopped with error");
    }
    exec_runtime_logging::shutdown();
    if result.is_err() {
        std::process::exit(1);
    }
}
