//! Process and socket fixtures for the OSS backend supervisor tests.

use std::fs;
use std::io::{Read, Write};
use std::os::unix::{fs::PermissionsExt, net::UnixListener};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::Duration;

fn write_executable(path: &Path, body: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, body).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

/// Spawns a lightweight Unix-socket PG v3 mock that answers startup and simple bootstrap queries.
pub(super) fn spawn_fake_pg_wire(socket_dir: PathBuf, stop: Arc<AtomicBool>) {
    std::thread::spawn(move || {
        fs::create_dir_all(&socket_dir).unwrap();
        let sock_path = socket_dir.join(".s.PGSQL.5432");
        let _ = fs::remove_file(&sock_path);
        let listener = UnixListener::bind(&sock_path).unwrap();
        listener.set_nonblocking(true).unwrap();
        while !stop.load(Ordering::Acquire) {
            if let Ok((mut stream, _)) = listener.accept() {
                std::thread::spawn(move || {
                    let _ = stream.set_nonblocking(false);
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                    let mut len_buf = [0u8; 4];
                    if stream.read_exact(&mut len_buf).is_err() {
                        return;
                    }
                    let startup_len = i32::from_be_bytes(len_buf) as usize;
                    let mut body = vec![0u8; startup_len.saturating_sub(4)];
                    let _ = stream.read_exact(&mut body);
                    // AuthOk ('R', len=8, code=0) + ReadyForQuery ('Z', len=5, 'I')
                    let _ =
                        stream.write_all(b"R\x00\x00\x00\x08\x00\x00\x00\x00Z\x00\x00\x00\x05I");
                    let _ = stream.flush();
                    loop {
                        let mut hdr = [0u8; 5];
                        if stream.read_exact(&mut hdr).is_err() {
                            break;
                        }
                        let qlen = (i32::from_be_bytes(hdr[1..5].try_into().unwrap()) as usize)
                            .saturating_sub(4);
                        let mut qbody = vec![0u8; qlen];
                        if stream.read_exact(&mut qbody).is_err() {
                            break;
                        }
                        if hdr[0] == b'Q' {
                            let _ = stream.write_all(b"C\x00\x00\x00\x07OK\x00Z\x00\x00\x00\x05I");
                            let _ = stream.flush();
                        }
                    }
                });
            } else {
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        let _ = fs::remove_file(&sock_path);
    });
}

pub(super) fn build_fake_oss_runtime(runtime_dir: &Path, major_version: &str) {
    write_executable(
        &runtime_dir.join("postgres/bin/initdb"),
        &format!(
            "#!/bin/sh\nfor arg in \"$@\"; do\n  case \"$arg\" in\n    --pgdata=*) pgdata=\"${{arg#--pgdata=}}\" ;;\n  esac\ndone\nmkdir -p \"$pgdata\"\nchmod 0700 \"$pgdata\"\nprintf '%s\\n' '{major_version}' > \"$pgdata/PG_VERSION\"\n: > \"$pgdata/postgresql.conf\"\n"
        ),
    );
    write_executable(
        &runtime_dir.join("postgres/bin/postgres"),
        &format!(
            "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then\n  echo 'postgres (PostgreSQL) {major_version}.2'\n  exit 0\nfi\nprintf '%s\\n' \"$$\" >> \"$2/fake-starts\"\ntrap 'exit 0' TERM INT\nwhile :; do sleep 1; done\n"
        ),
    );
    write_executable(
        &runtime_dir.join("postgres/bin/pg_dump"),
        r#"#!/bin/sh
root="${0%/postgres/bin/pg_dump}"
pid=$(/bin/cat "$root/api-pid")
if kill -0 "$pid" 2>/dev/null; then exit 1; fi
printf 'CREATE TABLE public.demo (id int);\n'
"#,
    );
    write_executable(
        &runtime_dir.join("postgres/bin/psql"),
        r#"#!/bin/sh
root="${0%/postgres/bin/psql}"
for arg in "$@"; do
  if [ "$arg" = "--single-transaction" ]; then
    : > "$root/restored-by-psql"
    exit 0
  fi
done
exit 1
"#,
    );
    write_executable(
        &runtime_dir.join("bin/exec-api"),
        r#"#!/usr/bin/env python3
import http.server, json, os, signal, socketserver, sys, tempfile

token_file = os.environ["EXEC_OSS_TOKEN_FILE"]
ep_file = os.environ["EXEC_OSS_API_ENDPOINT_FILE"]
epoch = int(os.environ["EXEC_OSS_SUPERVISOR_EPOCH"])
root = os.path.dirname(os.path.dirname(__file__))
fail_once = os.path.join(root, "fail-api-once")
with open(os.path.join(root, "api-pid"), "w") as f:
    f.write(str(os.getpid()))

class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_GET(self):
        expected = "Bearer " + open(token_file).read().strip()
        if self.headers.get("Authorization") != expected:
            self.send_response(401); self.end_headers(); return
        if self.path == "/v1/orchestration/settings":
            self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers()
            self.wfile.write(b"{}"); return
        self.send_response(404); self.end_headers()

srv = socketserver.TCPServer(("127.0.0.1", 0), Handler)
port = srv.server_address[1]
fd, tmp = tempfile.mkstemp(dir=os.path.dirname(ep_file))
with os.fdopen(fd, "w") as f:
    os.fchmod(f.fileno(), 0o600)
    json.dump({"url": f"http://127.0.0.1:{port}", "pid": os.getpid(), "epoch": epoch}, f)
os.replace(tmp, ep_file)
if os.path.exists(fail_once):
    os.unlink(fail_once)
    sys.exit(1)
signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
srv.serve_forever()
"#,
    );
}
