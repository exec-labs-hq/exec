//! Thin entry point. All logic lives in the library so clients can reuse it.

fn main() {
    if let Err(error) = exec_daemon::run() {
        eprintln!("[execd] fatal: {error}");
        std::process::exit(1);
    }
}
