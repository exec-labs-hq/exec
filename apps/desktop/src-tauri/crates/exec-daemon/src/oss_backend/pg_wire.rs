//! Minimal PostgreSQL v3 Unix-socket client for database bootstrap.

use std::io::{self, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::Duration;

use super::pg_scram::authenticate_scram_sha256;

const PG_SOCKET_NAME: &str = ".s.PGSQL.5432";
const SOCKET_IO_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;

pub(super) fn ensure_exec_database(socket_dir: &Path, password: &str) -> io::Result<()> {
    let mut admin = PgConn::connect(socket_dir, "postgres", password)?;
    match admin.simple_query("CREATE DATABASE exec;") {
        Ok(()) => {}
        Err(PgQueryError::SqlState(code)) if code == "42P04" => {}
        Err(err) => return Err(err.into_io()),
    }
    let mut app_db = PgConn::connect(socket_dir, "exec", password)?;
    app_db
        .simple_query("SELECT 1;")
        .map_err(PgQueryError::into_io)
}

// Used only for a candidate whose restore-pending marker was written before initialization.
pub(super) fn reset_restore_candidate(socket_dir: &Path, password: &str) -> io::Result<()> {
    let mut admin = PgConn::connect(socket_dir, "postgres", password)?;
    admin
        .simple_query("DROP DATABASE IF EXISTS exec;")
        .map_err(PgQueryError::into_io)?;
    admin
        .simple_query("CREATE DATABASE exec;")
        .map_err(PgQueryError::into_io)
}

enum PgQueryError {
    Io(io::Error),
    SqlState(String),
}

impl PgQueryError {
    fn into_io(self) -> io::Error {
        match self {
            Self::Io(e) => e,
            Self::SqlState(code) => io::Error::other(format!("postgres sqlstate {code}")),
        }
    }
}

pub(super) struct PgConn {
    stream: UnixStream,
}

impl PgConn {
    fn connect(socket_dir: &Path, database: &str, password: &str) -> io::Result<Self> {
        let stream = UnixStream::connect(socket_dir.join(PG_SOCKET_NAME))?;
        stream.set_read_timeout(Some(SOCKET_IO_TIMEOUT))?;
        stream.set_write_timeout(Some(SOCKET_IO_TIMEOUT))?;
        let mut conn = Self { stream };
        conn.authenticate(database, password)?;
        Ok(conn)
    }

    fn authenticate(&mut self, database: &str, password: &str) -> io::Result<()> {
        let mut body = Vec::new();
        body.extend_from_slice(&196_608i32.to_be_bytes());
        for kv in ["user", "exec", "database", database] {
            body.extend_from_slice(kv.as_bytes());
            body.push(0);
        }
        body.push(0);
        let len = (body.len() + 4) as i32;
        self.stream.write_all(&len.to_be_bytes())?;
        self.stream.write_all(&body)?;
        self.stream.flush()?;

        loop {
            let (tag, payload) = self.read_frame()?;
            match tag {
                b'R' => {
                    if payload.len() < 4 {
                        return Err(io::Error::new(
                            io::ErrorKind::InvalidData,
                            "short auth frame",
                        ));
                    }
                    match i32::from_be_bytes(payload[..4].try_into().unwrap()) {
                        0 => {}
                        10 => authenticate_scram_sha256(self, password)?,
                        _ => return Err(io::Error::other("unsupported postgres auth method")),
                    }
                }
                b'Z' => return Ok(()),
                b'E' => return Err(io::Error::other("postgres startup rejected")),
                _ => {}
            }
        }
    }

    fn simple_query(&mut self, sql: &str) -> Result<(), PgQueryError> {
        let mut payload = Vec::with_capacity(sql.len() + 1);
        payload.extend_from_slice(sql.as_bytes());
        payload.push(0);
        self.write_tagged(b'Q', &payload)
            .map_err(PgQueryError::Io)?;
        self.drain_until_ready()
    }

    fn drain_until_ready(&mut self) -> Result<(), PgQueryError> {
        let mut err_state: Option<String> = None;
        loop {
            let (tag, payload) = self.read_frame().map_err(PgQueryError::Io)?;
            match tag {
                b'E' => err_state = Some(parse_sqlstate(&payload)),
                b'Z' => {
                    return match err_state {
                        Some(code) => Err(PgQueryError::SqlState(code)),
                        None => Ok(()),
                    };
                }
                _ => {}
            }
        }
    }

    pub(super) fn write_tagged(&mut self, tag: u8, payload: &[u8]) -> io::Result<()> {
        let len = (payload.len() + 4) as i32;
        self.stream.write_all(&[tag])?;
        self.stream.write_all(&len.to_be_bytes())?;
        self.stream.write_all(payload)?;
        self.stream.flush()
    }

    pub(super) fn read_frame(&mut self) -> io::Result<(u8, Vec<u8>)> {
        let mut header = [0u8; 5];
        self.stream.read_exact(&mut header)?;
        let len = i32::from_be_bytes(header[1..5].try_into().unwrap());
        if len < 4 || (len as usize) - 4 > MAX_FRAME_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "invalid pg frame length",
            ));
        }
        let mut body = vec![0u8; (len as usize) - 4];
        self.stream.read_exact(&mut body)?;
        Ok((header[0], body))
    }
}

fn parse_sqlstate(payload: &[u8]) -> String {
    let mut idx = 0;
    while idx < payload.len() && payload[idx] != 0 {
        let field = payload[idx];
        idx += 1;
        let end = payload[idx..]
            .iter()
            .position(|&b| b == 0)
            .map_or(payload.len(), |p| idx + p);
        if field == b'C' {
            return String::from_utf8_lossy(&payload[idx..end]).into_owned();
        }
        idx = (end + 1).min(payload.len());
    }
    "unknown".to_owned()
}
