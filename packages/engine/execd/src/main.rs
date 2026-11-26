//! Binary entrypoint for `exec-audiod`, Exec's realtime audio engine.
//!
//! The library owns command parsing and the daemon control loop. Keeping this
//! file tiny makes the package easier to test and leaves future audio controls
//! and service APIs out of the process wrapper.
//!
//! Plain English: collect command-line arguments, ask the engine library to run
//! the requested mode, and exit with its status code.

fn main() {
    let diagnostics = exec_runtime_diagnostics::RuntimeRecorder::from_environment(
        exec_runtime_diagnostics::RuntimeKind::Engine,
    );
    let args: Vec<String> = std::env::args().skip(1).collect();
    let exit_code = exec_audiod::daemon::run(exec_audiod::cli::parse_args(&args));
    if exit_code == 0 {
        diagnostics.health_changed("audio", "healthy", "engine_stopped_cleanly");
    } else {
        diagnostics.health_changed("audio", "unavailable", "engine_exit_nonzero");
    }
    diagnostics.lifecycle("shutdown", "process_stopping");
    tracing::info!(target: "engine", exit_code, "audio engine stopped");
    exec_runtime_logging::shutdown();
    std::process::exit(exit_code);
}
