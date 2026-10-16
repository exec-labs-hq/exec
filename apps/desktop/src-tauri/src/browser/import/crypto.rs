//! Chrome cookie decryption for the macOS "v10" scheme.
//!
//! Chrome on macOS encrypts each cookie value with AES-128-CBC under a key
//! derived from a password stored in the login Keychain ("Chrome Safe Storage").
//! The parameters below are fixed by Chrome and have been stable for years:
//! PBKDF2-HMAC-SHA1 with the salt "saltysalt" and 1003 iterations, a 16-byte
//! key, and an all-spaces IV. This module is pure and deterministic - the only
//! input from the outside world is the password - so it is fully unit-tested by
//! encrypting a known value and decrypting it back.
//!
//! AES here is the vetted `aes` block cipher; only the CBC chaining (a plain XOR
//! per block) and PKCS7 unpadding are done here, both trivial and covered by the
//! round-trip test.

use std::num::NonZeroU32;

use aes::cipher::generic_array::GenericArray;
use aes::cipher::{BlockDecrypt, KeyInit};
use aes::Aes128;
use ring::{digest, pbkdf2};

const SALT: &[u8] = b"saltysalt";
const ITERATIONS: u32 = 1003;
const KEY_LEN: usize = 16;
const BLOCK: usize = 16;
const IV: [u8; BLOCK] = [0x20; BLOCK];
const PREFIX: &[u8] = b"v10";

/// Derive the AES-128 key from the Keychain "Chrome Safe Storage" password.
pub fn derive_key(password: &[u8]) -> [u8; KEY_LEN] {
    let mut key = [0u8; KEY_LEN];
    let iterations = NonZeroU32::new(ITERATIONS).expect("iteration count is non-zero");
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA1,
        iterations,
        SALT,
        password,
        &mut key,
    );
    key
}

/// Decrypt one Chrome `encrypted_value` into its cookie value text.
///
/// Chrome's cookie database version 24 and later prepend the SHA-256 of the
/// cookie's host to the plaintext. `hashed_host` is that host when the
/// database says so: the prefix must match it exactly and is removed. Earlier
/// databases carry the bare value. Returns an error rather than panicking on
/// any malformed input, so one bad cookie is skipped and the rest still import.
pub fn decrypt_value(
    encrypted: &[u8],
    key: &[u8; KEY_LEN],
    hashed_host: Option<&str>,
) -> Result<String, String> {
    let mut plain = decrypt_bytes(encrypted, key)?;
    if let Some(host) = hashed_host {
        let hash = digest::digest(&digest::SHA256, host.as_bytes());
        if !plain.starts_with(hash.as_ref()) {
            return Err("Cookie does not belong to its site.".to_owned());
        }
        plain.drain(..hash.as_ref().len());
    }
    String::from_utf8(plain).map_err(|_| "Cookie value is not text.".to_owned())
}

/// Decrypt one Chrome saved password. Passwords never carry a host-hash
/// prefix, so the plaintext must be valid text exactly as is.
pub fn decrypt_password(encrypted: &[u8], key: &[u8; KEY_LEN]) -> Result<String, String> {
    String::from_utf8(decrypt_bytes(encrypted, key)?)
        .map_err(|_| "Password is not text.".to_owned())
}

fn decrypt_bytes(encrypted: &[u8], key: &[u8; KEY_LEN]) -> Result<Vec<u8>, String> {
    let body = encrypted
        .strip_prefix(PREFIX)
        .ok_or("Unrecognized cookie encryption.")?;
    if body.is_empty() || body.len() % BLOCK != 0 {
        return Err("Cookie ciphertext is malformed.".to_owned());
    }

    let cipher = Aes128::new(GenericArray::from_slice(key));
    let mut plain = Vec::with_capacity(body.len());
    let mut previous = IV;
    for chunk in body.as_chunks::<BLOCK>().0 {
        let mut block = *GenericArray::<u8, _>::from_slice(chunk);
        cipher.decrypt_block(&mut block);
        for (byte, mask) in block.iter_mut().zip(previous.iter()) {
            *byte ^= mask;
        }
        plain.extend_from_slice(&block);
        previous.copy_from_slice(chunk);
    }

    strip_pkcs7(&mut plain)?;
    Ok(plain)
}

/// Remove PKCS7 padding, rejecting any byte pattern that is not valid padding.
fn strip_pkcs7(data: &mut Vec<u8>) -> Result<(), String> {
    let pad = *data.last().ok_or("Empty cookie plaintext.")? as usize;
    if pad == 0 || pad > BLOCK || pad > data.len() {
        return Err("Invalid cookie padding.".to_owned());
    }
    if data[data.len() - pad..]
        .iter()
        .any(|&byte| byte as usize != pad)
    {
        return Err("Invalid cookie padding.".to_owned());
    }
    data.truncate(data.len() - pad);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use aes::cipher::BlockEncrypt;

    /// Encrypt a value exactly as Chrome would, to prove decryption round-trips.
    fn encrypt_v10(plaintext: &[u8], key: &[u8; KEY_LEN]) -> Vec<u8> {
        let pad = BLOCK - (plaintext.len() % BLOCK);
        let mut data = plaintext.to_vec();
        data.extend(std::iter::repeat_n(pad as u8, pad));

        let cipher = Aes128::new(GenericArray::from_slice(key));
        let mut previous = IV;
        let mut out = PREFIX.to_vec();
        for chunk in data.as_chunks::<BLOCK>().0 {
            let mut block = [0u8; BLOCK];
            for index in 0..BLOCK {
                block[index] = chunk[index] ^ previous[index];
            }
            let mut ga = *GenericArray::<u8, _>::from_slice(&block);
            cipher.encrypt_block(&mut ga);
            out.extend_from_slice(&ga);
            previous.copy_from_slice(&ga);
        }
        out
    }

    #[test]
    fn round_trips_a_cookie_value() {
        let key = derive_key(b"peanuts");
        let cipher_text = encrypt_v10(b"SID=abc123def456; path=/", &key);
        assert_eq!(
            decrypt_value(&cipher_text, &key, None).unwrap(),
            "SID=abc123def456; path=/"
        );
    }

    #[test]
    fn round_trips_a_block_aligned_value() {
        // 16 bytes exactly, forcing a full extra padding block.
        let key = derive_key(b"another-secret");
        let cipher_text = encrypt_v10(b"0123456789abcdef", &key);
        assert_eq!(
            decrypt_value(&cipher_text, &key, None).unwrap(),
            "0123456789abcdef"
        );
    }

    #[test]
    fn strips_the_host_hash_of_version_24_databases() {
        let key = derive_key(b"peanuts");
        let mut plain = digest::digest(&digest::SHA256, b".google.com")
            .as_ref()
            .to_vec();
        plain.extend_from_slice(b"g.a000-token");
        let cipher_text = encrypt_v10(&plain, &key);
        assert_eq!(
            decrypt_value(&cipher_text, &key, Some(".google.com")).unwrap(),
            "g.a000-token"
        );
        // A value hashed for another site is refused, never mis-decoded.
        assert!(decrypt_value(&cipher_text, &key, Some(".youtube.com")).is_err());
    }

    #[test]
    fn derive_key_is_deterministic_and_sized() {
        assert_eq!(derive_key(b"peanuts"), derive_key(b"peanuts"));
        assert_eq!(derive_key(b"peanuts").len(), KEY_LEN);
        assert_ne!(derive_key(b"peanuts"), derive_key(b"different"));
    }

    #[test]
    fn passwords_decrypt_exactly_without_the_cookie_prefix_rule() {
        let key = derive_key(b"pw");
        // Every byte of a long password comes back exactly.
        let secret = "correct-horse-battery-staple-0123456789!";
        assert_eq!(
            decrypt_password(&encrypt_v10(secret.as_bytes(), &key), &key).unwrap(),
            secret
        );
        assert!(decrypt_password(&encrypt_v10(&[0xff, 0xfe], &key), &key).is_err());
    }

    #[test]
    fn rejects_unprefixed_ciphertext() {
        let key = derive_key(b"x");
        assert!(decrypt_value(b"plain nonsense", &key, None).is_err());
    }

    #[test]
    fn rejects_wrong_key() {
        let cipher_text = encrypt_v10(b"secret-cookie", &derive_key(b"right"));
        // A wrong key yields garbage that fails padding or UTF-8 validation.
        assert!(decrypt_value(&cipher_text, &derive_key(b"wrong"), None).is_err());
    }
}
