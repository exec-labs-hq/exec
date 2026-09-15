//! Command-line parsing for the `exec-audiod` audio engine.
//!
//! Why: the binary entrypoint should only start the process. Keeping argument
//! parsing here lets tests and future hosts choose live audio, loopback, replay,
//! help, or version modes without depending on a large `main.rs`.
//!
//! Plain English: this file reads the command-line words after `exec-audiod` and turns
//! them into one small enum that says what the engine should do.

/// What the CLI asked for.
pub enum Mode {
    /// Real devices (default) or `--loopback` fake pair; full protocol on stdio.
    Duplex {
        /// true = use an in-process fake playback/capture pair for tests.
        loopback: bool,
    },
    /// `--replay <wav>`: offline capture pipeline, JSON lines on stdout.
    Replay(String),
    /// Print usage and exit successfully.
    Help,
    /// Print package/protocol versions and exit successfully.
    Version,
}

/// Parse already-collected CLI args into an engine mode.
pub fn parse_args(args: &[String]) -> Result<Mode, String> {
    match args {
        [] => Ok(Mode::Duplex { loopback: false }),
        [a] if a == "--loopback" => Ok(Mode::Duplex { loopback: true }),
        [a] if a == "--help" || a == "-h" => Ok(Mode::Help),
        [a] if a == "--version" || a == "-V" => Ok(Mode::Version),
        [a, path] if a == "--replay" => Ok(Mode::Replay(path.clone())),
        other => Err(format!("unrecognized arguments: {}", other.join(" "))),
    }
}
