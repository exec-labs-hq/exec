fn main() {
    if exec_browser_mcp::run().is_err() {
        eprintln!("exec-browser-mcp: unavailable");
        std::process::exit(2);
    }
}
