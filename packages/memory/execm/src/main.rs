//! Binary entrypoint for the `execm` local memory engine.
//!
//! The real work lives in the library modules: `cli` parses process settings
//! and `daemon` runs the NDJSON stdio loop. Keeping this file tiny makes the
//! package easier to test and gives future CRUD/service code a cleaner home.
//!
//! Plain English: start the memory helper, print a fatal error if startup
//! fails, and return the process exit code.

fn main() {
    let diagnostics = exec_runtime_diagnostics::RuntimeRecorder::from_environment(
        exec_runtime_diagnostics::RuntimeKind::Memory,
    );
    if let Err(e) = execm::daemon::run(execm::cli::parse_args()) {
        diagnostics.health_changed("memory", "unavailable", "daemon_failed");
        diagnostics.lifecycle("shutdown", "process_stopping");
        eprintln!("[execm] fatal: {e}");
        std::process::exit(1);
    }
    diagnostics.health_changed("memory", "healthy", "daemon_stopped_cleanly");
    diagnostics.lifecycle("shutdown", "process_stopping");
}
