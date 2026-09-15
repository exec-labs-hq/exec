use sha2::{Digest, Sha256};

pub fn content_hash(value: &str) -> String {
    let digest = Sha256::digest(value.as_bytes());
    format!("{digest:x}")
}
