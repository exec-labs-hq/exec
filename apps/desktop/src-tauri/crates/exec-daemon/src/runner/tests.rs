//! Unit tests for `EncryptedSecretVault`, Ed25519 runner PoP, and `ssh-stdio` framing.

use std::io::{self, Cursor, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixListener;
use std::sync::{Arc, Mutex};

use crate::runner::{bridge_ssh_stdio, verify_ed25519_base64, RunnerIdentity};
use crate::secrets_file::{EncryptedSecretVault, VaultError};
use crate::transport::local::SSH_SOCKET_NAME;
use crate::transport::token::ChannelToken;

#[derive(Clone, Default)]
struct SharedBuf(Arc<Mutex<Vec<u8>>>);

impl Write for SharedBuf {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[test]
fn encrypted_secret_vault_enforces_0600_and_detects_tampering() {
    let dir = tempfile::tempdir().unwrap();
    let vault = EncryptedSecretVault::open(dir.path());
    assert_eq!(vault.get("com.exec.app", "codex").unwrap(), None);

    vault
        .set(
            "com.exec.app",
            "harness-api-key:u1:codex",
            Some("sk-secret-123"),
        )
        .unwrap();
    vault
        .set("com.exec.loop-mcp", "linear_tok", Some("lin-456"))
        .unwrap();

    let enc_path = dir.path().join("secrets/vault.v1.enc");
    let key_path = dir.path().join("secrets/vault.key");
    assert_eq!(
        std::fs::metadata(&enc_path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert_eq!(
        std::fs::metadata(&key_path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    let raw = std::fs::read(&enc_path).unwrap();
    assert!(!String::from_utf8_lossy(&raw).contains("sk-secret-123"));

    assert_eq!(
        vault.get_harness_api_key("u1", "codex").unwrap().as_deref(),
        Some("sk-secret-123")
    );
    assert_eq!(
        vault.resolve_secret_ref("linear_tok").unwrap().as_deref(),
        Some("lin-456")
    );

    std::fs::set_permissions(&enc_path, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert_eq!(
        vault.get_harness_api_key("u1", "codex"),
        Err(VaultError::InsecurePermissions)
    );
    std::fs::set_permissions(&enc_path, std::fs::Permissions::from_mode(0o600)).unwrap();

    let mut tampered = std::fs::read(&enc_path).unwrap();
    let last = tampered.len() - 1;
    tampered[last] ^= 0x55;
    std::fs::write(&enc_path, tampered).unwrap();
    std::fs::set_permissions(&enc_path, std::fs::Permissions::from_mode(0o600)).unwrap();
    assert_eq!(
        vault.get_harness_api_key("u1", "codex"),
        Err(VaultError::CorruptOrTampered)
    );
}

#[test]
fn runner_identity_persists_and_signs_domain_separated_pop_and_ssh_hello() {
    let dir = tempfile::tempdir().unwrap();
    let id1 = RunnerIdentity::load_or_create(dir.path()).unwrap();
    let id2 = RunnerIdentity::load_or_create(dir.path()).unwrap();
    assert_eq!(id1.runner_instance_id(), id2.runner_instance_id());
    assert!(id1.runner_instance_id().starts_with("runinst_"));
    assert!(id1.key_fingerprint().starts_with("SHA256:"));

    let pop = id1.sign_pop("claim", "enr_123", "nonce_abc");
    let expected_pop = format!(
        "exec-runner-pop-v1:claim:enr_123:{}:nonce_abc",
        id1.runner_instance_id()
    );
    assert!(verify_ed25519_base64(
        id1.public_key_base64(),
        expected_pop.as_bytes(),
        &pop
    ));
    assert!(!verify_ed25519_base64(
        id1.public_key_base64(),
        b"exec-runner-pop-v1:renew:enr_123:x",
        &pop
    ));

    let ts_sig = id1.sign_pop_timestamped("renew", "n9", 1_760_000_000_000);
    assert!(verify_ed25519_base64(
        id1.public_key_base64(),
        b"exec-runner-pop-v1:renew:n9:1760000000000",
        &ts_sig
    ));

    let hello_sig = id1.sign_ssh_hello("deadbeef");
    let expected_hello = format!("exec-ssh-hello-v1:{}:deadbeef", id1.runner_instance_id());
    assert!(verify_ed25519_base64(
        id1.public_key_base64(),
        expected_hello.as_bytes(),
        &hello_sig
    ));
}

#[test]
fn ssh_stdio_emits_signed_ready_preamble_and_pumps_socket_bidirectionally() {
    let dir = tempfile::tempdir().unwrap();
    let token = ChannelToken::mint_ssh(dir.path()).unwrap();
    let id = RunnerIdentity::load_or_create(dir.path()).unwrap();
    let sock_path = dir.path().join(SSH_SOCKET_NAME);
    let listener = UnixListener::bind(&sock_path).unwrap();

    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut received = Vec::new();
        stream.read_to_end(&mut received).unwrap();
        assert_eq!(received, b"PING_FRAME\n");
        stream.write_all(b"PONG_FRAME\n").unwrap();
    });

    let out = SharedBuf::default();
    bridge_ssh_stdio(
        dir.path(),
        Some("aa11bb22"),
        Cursor::new(b"PING_FRAME\n".to_vec()),
        out.clone(),
    )
    .unwrap();
    server.join().unwrap();

    let bytes = out.0.lock().unwrap().clone();
    let text = String::from_utf8(bytes).unwrap();
    let (preamble_line, rest) = text.split_once('\n').unwrap();
    assert_eq!(rest, "PONG_FRAME\n");
    let v: serde_json::Value = serde_json::from_str(preamble_line).unwrap();
    assert_eq!(v["type"], "exec_ssh_ready");
    assert_eq!(v["channelToken"], token.value());
    assert_eq!(v["runnerInstanceId"], id.runner_instance_id());
    let sig = v["signature"].as_str().unwrap();
    let expected = format!("exec-ssh-hello-v1:{}:aa11bb22", id.runner_instance_id());
    assert!(verify_ed25519_base64(
        v["publicKey"].as_str().unwrap(),
        expected.as_bytes(),
        sig
    ));
}

#[test]
fn ssh_stdio_returns_when_daemon_closes_even_if_input_is_open() {
    use std::os::unix::net::UnixStream;
    use std::sync::mpsc;
    use std::time::Duration;

    let dir = tempfile::tempdir().unwrap();
    let _token = ChannelToken::mint_ssh(dir.path()).unwrap();
    let listener = UnixListener::bind(dir.path().join(SSH_SOCKET_NAME)).unwrap();
    let (input, mut input_writer) = UnixStream::pair().unwrap();
    let (result_tx, result_rx) = mpsc::channel();

    let server = std::thread::spawn(move || {
        let (mut conn, _) = listener.accept().unwrap();
        let mut received = [0];
        conn.read_exact(&mut received).unwrap();
        assert_eq!(received, *b"x");
    });
    let pump = std::thread::spawn(move || {
        let result = bridge_ssh_stdio(dir.path(), None, input, io::sink());
        let _ = result_tx.send(result);
    });

    input_writer.write_all(b"x").unwrap();
    server.join().unwrap();
    let result = result_rx.recv_timeout(Duration::from_millis(500));
    drop(input_writer);
    pump.join().unwrap();
    result
        .expect("daemon closure should finish the pump without input EOF")
        .unwrap();
}
