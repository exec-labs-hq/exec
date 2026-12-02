//! SCRAM-SHA-256 authentication exchange for PostgreSQL v3 wire connections.

use std::io;
use std::num::NonZeroU32;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use ring::{hmac, pbkdf2};
use sha2::{Digest, Sha256};

use super::pg_wire::PgConn;

pub(super) fn authenticate_scram_sha256(conn: &mut PgConn, password: &str) -> io::Result<()> {
    let mut nonce_raw = [0u8; 18];
    getrandom::getrandom(&mut nonce_raw).map_err(|_| io::Error::other("rng failed"))?;
    let client_nonce = BASE64.encode(nonce_raw);
    let client_first_bare = format!("n=,r={client_nonce}");
    let initial_msg = format!("n,,{client_first_bare}");
    let mut sasl_init = Vec::with_capacity(initial_msg.len() + 20);
    sasl_init.extend_from_slice(b"SCRAM-SHA-256\0");
    sasl_init.extend_from_slice(&(initial_msg.len() as i32).to_be_bytes());
    sasl_init.extend_from_slice(initial_msg.as_bytes());
    conn.write_tagged(b'p', &sasl_init)?;

    let (tag, cont) = conn.read_frame()?;
    if tag != b'R' || cont.len() < 4 || i32::from_be_bytes(cont[..4].try_into().unwrap()) != 11 {
        return Err(io::Error::other("expected SASLContinue"));
    }
    let server_first = std::str::from_utf8(&cont[4..])
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "invalid scram utf8"))?;
    let (mut snonce, mut salt_b64, mut iters) = ("", "", 0u32);
    for part in server_first.split(',') {
        if let Some(v) = part.strip_prefix("r=") {
            snonce = v;
        } else if let Some(v) = part.strip_prefix("s=") {
            salt_b64 = v;
        } else if let Some(v) = part.strip_prefix("i=") {
            iters = v.parse().unwrap_or(0);
        }
    }
    let Some(iter_nz) = NonZeroU32::new(iters) else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid scram iterations",
        ));
    };
    if !snonce.starts_with(&client_nonce) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "scram nonce mismatch",
        ));
    }
    let salt = BASE64
        .decode(salt_b64)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "invalid scram salt"))?;
    let mut salted_pw = [0u8; 32];
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA256,
        iter_nz,
        &salt,
        password.as_bytes(),
        &mut salted_pw,
    );
    let key = hmac::Key::new(hmac::HMAC_SHA256, &salted_pw);
    let client_key = hmac::sign(&key, b"Client Key");
    let stored_key = Sha256::digest(client_key.as_ref());
    let client_final_no_proof = format!("c=biws,r={snonce}");
    let auth_msg = format!("{client_first_bare},{server_first},{client_final_no_proof}");
    let client_sig = hmac::sign(
        &hmac::Key::new(hmac::HMAC_SHA256, &stored_key),
        auth_msg.as_bytes(),
    );
    let proof: Vec<u8> = client_key
        .as_ref()
        .iter()
        .zip(client_sig.as_ref().iter())
        .map(|(a, b)| a ^ b)
        .collect();
    let final_msg = format!("{client_final_no_proof},p={}", BASE64.encode(proof));
    conn.write_tagged(b'p', final_msg.as_bytes())?;

    let (tag2, fin) = conn.read_frame()?;
    if tag2 != b'R' || fin.len() < 4 || i32::from_be_bytes(fin[..4].try_into().unwrap()) != 12 {
        return Err(io::Error::other("scram authentication rejected"));
    }
    Ok(())
}
