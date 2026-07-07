//! Standard Tauri build script — generates the context (config, capabilities,
//! icons) that `tauri::generate_context!()` in main.rs consumes at compile time.

fn main() {
    tauri_build::build()
}
