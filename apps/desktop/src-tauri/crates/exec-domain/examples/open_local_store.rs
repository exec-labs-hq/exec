//! Open or initialize a local desktop database through the application's store.

use std::path::PathBuf;

fn main() -> Result<(), String> {
    let mut arguments = std::env::args_os().skip(1);
    let path = arguments
        .next()
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
        .ok_or_else(|| "usage: open_local_store <path-to-exec.db>".to_owned())?;
    if arguments.next().is_some() {
        return Err("usage: open_local_store <path-to-exec.db>".to_owned());
    }
    exec_domain::store::Store::open(&path)?;
    Ok(())
}
