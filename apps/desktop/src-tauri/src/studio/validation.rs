use base64::Engine;
use exec_domain::reliability::ServiceError;

use super::host::errors;

pub(crate) fn id(value: &str) -> Result<(), ServiceError> {
    if value.is_empty() || value.len() > 128 {
        return Err(errors::invalid());
    }
    Ok(())
}

pub(crate) fn validate_update(value: &str) -> Result<(), ServiceError> {
    const LIMIT: usize = 128 * 1024 * 1024;
    if value.len() > LIMIT.div_ceil(3) * 4 {
        return Err(errors::too_large());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(value)
        .map_err(|_| errors::invalid())?;
    if bytes.len() > LIMIT {
        return Err(errors::too_large());
    }
    Ok(())
}
