//! Initialize a disposable memory database or add memory to a production domain database.

use std::error::Error;
use std::fs::OpenOptions;
use std::path::{Path, PathBuf};

use exec_memoryd::db::{
    open::{configure_pragmas, open_connection},
    run_runtime_migrations, run_runtime_migrations_with,
};
use rusqlite::{Connection, OpenFlags};

fn main() -> Result<(), Box<dyn Error>> {
    let usage = "Usage: create_baseline_source DATABASE [--projection] [--existing]";
    let mut args = std::env::args_os().skip(1);
    let path = PathBuf::from(args.next().ok_or(usage)?);
    let mut projection = false;
    let mut existing = false;
    for flag in args {
        match flag.to_str() {
            Some("--projection") if !projection => projection = true,
            Some("--existing") if !existing => existing = true,
            _ => return Err(usage.into()),
        }
    }
    let mut database = if existing {
        let parent = path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."))
            .canonicalize()?;
        let conn = Connection::open_with_flags(
            parent.join(path.file_name().ok_or(usage)?),
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_NOFOLLOW
                | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        let production_domain: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM schema_migrations
                WHERE production_version=1 AND length(checksum)=64)",
            [],
            |row| row.get(0),
        )?;
        if !production_domain {
            return Err("Initialize the production desktop schema before using --existing".into());
        }
        configure_pragmas(&conn)?;
        conn
    } else {
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)?;
        open_connection(&path)?
    };
    if existing && !projection {
        run_runtime_migrations(&mut database)?;
    } else {
        run_runtime_migrations_with(&mut database, projection)?;
    }
    Ok(())
}
