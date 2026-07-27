//! Binary entrypoint for the `execm` local memory engine.
//!
//! The real work lives in the library modules: `cli` parses process settings
//! and `daemon` runs the NDJSON stdio loop. Keeping this file tiny makes the
//! package easier to test and gives future CRUD/service code a cleaner home.
//!
//! Plain English: start the memory helper, print a fatal error if startup
//! fails, and return the process exit code.

fn main() {
    if let Err(e) = execm::daemon::run(execm::cli::parse_args()) {
        eprintln!("[execm] fatal: {e}");
        std::process::exit(1);
    }
}
