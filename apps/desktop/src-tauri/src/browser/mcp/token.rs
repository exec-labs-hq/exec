use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use ring::rand::{SecureRandom, SystemRandom};

/// Mint one unguessable token for the lifetime of the desktop app process.
pub(super) fn mint() -> Result<String, String> {
    let mut bytes = [0_u8; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "secure browser access could not be prepared".to_owned())?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}
