fn main() {
    if let Err(error) = exec_mcp::run() {
        eprintln!("exec-mcp: {error}");
        std::process::exit(1);
    }
}
