//! Binary entrypoint for `voxd`, Vox's realtime audio engine.
//!
//! The library owns command parsing and the daemon control loop. Keeping this
//! file tiny makes the package easier to test and leaves future audio controls
//! and service APIs out of the process wrapper.
//!
//! Plain English: collect command-line arguments, ask the engine library to run
//! the requested mode, and exit with its status code.

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    std::process::exit(voxd::daemon::run(voxd::cli::parse_args(&args)));
}
