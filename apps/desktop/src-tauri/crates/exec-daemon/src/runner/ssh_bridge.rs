//! `execd ssh-stdio` signed preamble and bidirectional Unix socket pump.

use std::io::{self, Read, Write};
use std::net::Shutdown;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::runner::enrollment::PersistedEnrollment;
use crate::runner::identity::RunnerIdentity;
use crate::runner::stdio::default_data_root;
use crate::transport::local::SSH_SOCKET_NAME;
use crate::transport::token::ChannelToken;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshReadyPreamble<'a> {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub protocol_version: u32,
    pub version: &'static str,
    pub exec_version: &'static str,
    pub runner_instance_id: &'a str,
    pub public_key: &'a str,
    pub signature: Option<String>,
    pub channel_token: String,
}

pub(super) fn run_ssh_stdio_cli(args: &[String]) -> i32 {
    let (mut data_root, mut nonce, mut bind_owner) = (None, None, None);
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--data-root" => {
                i += 1;
                data_root = args.get(i).map(PathBuf::from);
            }
            "--nonce" => {
                i += 1;
                nonce = args.get(i).cloned();
            }
            "--bind-owner" => {
                i += 1;
                bind_owner = args.get(i).cloned();
            }
            _ => return 2,
        }
        i += 1;
    }
    let root = data_root.unwrap_or_else(default_data_root);
    if let Err(err) = authorize_ssh_owner(&root, bind_owner.as_deref()) {
        tracing::warn!(target: "runner", kind = ?err.kind(), "ssh-stdio owner authorization refused");
        return 1;
    }
    match bridge_ssh_stdio(&root, nonce.as_deref(), io::stdin(), io::stdout()) {
        Ok(()) => 0,
        Err(_) => 1,
    }
}

fn authorize_ssh_owner(data_root: &Path, bind_owner: Option<&str>) -> io::Result<()> {
    if let Some(enr) = PersistedEnrollment::load(data_root)
        .map_err(|e| io::Error::new(io::ErrorKind::PermissionDenied, e))?
    {
        if enr.revoked {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "revoked"));
        }
        if bind_owner.is_some_and(|u| u != enr.user_id) {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "owner_mismatch",
            ));
        }
        return Ok(());
    }
    if let Some(owner) = bind_owner.map(str::trim).filter(|s| !s.is_empty()) {
        crate::accounts::bind_runner_owner_if_unclaimed(data_root, owner)
            .map_err(|_| io::Error::new(io::ErrorKind::PermissionDenied, "owner_locked"))?;
    }
    Ok(())
}

pub fn bridge_ssh_stdio<R, W>(
    data_root: &Path,
    nonce: Option<&str>,
    mut input: R,
    mut output: W,
) -> io::Result<()>
where
    R: Read + Send + 'static,
    W: Write + Send + 'static,
{
    let identity = RunnerIdentity::load_or_create(data_root)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    let channel_token = ChannelToken::read_ssh(data_root)?;
    let mut sock_read = UnixStream::connect(data_root.join(SSH_SOCKET_NAME))?;
    let mut sock_write = sock_read.try_clone()?;
    let signature = nonce
        .filter(|n| !n.is_empty())
        .map(|n| identity.sign_ssh_hello(n));
    let preamble = SshReadyPreamble {
        kind: "exec_ssh_ready",
        protocol_version: exec_protocol::EXEC_PROTOCOL_VERSION,
        version: env!("CARGO_PKG_VERSION"),
        exec_version: env!("CARGO_PKG_VERSION"),
        runner_instance_id: identity.runner_instance_id(),
        public_key: identity.public_key_base64(),
        signature,
        channel_token,
    };
    let line = serde_json::to_string(&preamble).map_err(io::Error::other)?;
    output.write_all(line.as_bytes())?;
    output.write_all(b"\n")?;
    output.flush()?;

    std::thread::spawn(move || {
        let _ = io::copy(&mut input, &mut sock_write);
        let _ = sock_write.flush();
        let _ = sock_write.shutdown(Shutdown::Write);
    });
    let result = copy_daemon_output(&mut sock_read, &mut output);
    let _ = sock_read.shutdown(Shutdown::Both);
    // The CLI exits when this returns. Its SSH stdin can stay open after
    // execd has stopped, so joining the input pump would delay reconnection.
    result
}

fn copy_daemon_output(sock_reader: &mut impl Read, output: &mut impl Write) -> io::Result<()> {
    let mut buf = [0u8; 16 * 1024];
    loop {
        let n = match sock_reader.read(&mut buf) {
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            result => result?,
        };
        if n == 0 {
            break;
        }
        output.write_all(&buf[..n])?;
        output.flush()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct InterruptedSocket(u8);

    impl Read for InterruptedSocket {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            let step = self.0;
            self.0 += 1;
            match step {
                0 => (&b"first "[..]).read(buffer),
                1 => Err(io::ErrorKind::Interrupted.into()),
                2 => (&b"second"[..]).read(buffer),
                _ => Ok(0),
            }
        }
    }

    #[test]
    fn relay_keeps_forwarding_after_an_interrupted_socket_read() {
        let mut output = Vec::new();
        copy_daemon_output(&mut InterruptedSocket(0), &mut output).unwrap();
        assert_eq!(output, b"first second");
    }
}
