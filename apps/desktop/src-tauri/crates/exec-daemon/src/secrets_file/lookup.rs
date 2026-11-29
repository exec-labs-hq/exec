//! Harness provider key and `secret_ref` resolution helpers on `EncryptedSecretVault`.

use exec_domain::harness_host::runtime::user_mcp;
use exec_domain::reliability::ServiceError;

use super::{EncryptedSecretVault, VaultError};

impl EncryptedSecretVault {
    pub fn get_harness_api_key(
        &self,
        user_id: &str,
        harness_id: &str,
    ) -> Result<Option<String>, VaultError> {
        if harness_id.trim().is_empty() {
            return Err(VaultError::InvalidInput);
        }
        for (svc, acct) in [
            (
                "com.exec.app",
                format!("harness-api-key:{user_id}:{harness_id}"),
            ),
            ("com.exec.app", format!("harness-api-key:{harness_id}")),
            ("com.exec.app", harness_id.to_owned()),
            ("com.exec.runner", harness_id.to_owned()),
        ] {
            if let Some(secret) = self.get(svc, &acct)? {
                return Ok(Some(secret));
            }
        }
        Ok(None)
    }

    pub fn resolve_secret_ref(&self, secret_ref: &str) -> Result<Option<String>, VaultError> {
        let trimmed = secret_ref.trim();
        if trimmed.is_empty() || trimmed.len() > 256 {
            return Err(VaultError::InvalidInput);
        }
        if let Some((svc, acct)) = trimmed
            .split_once(':')
            .filter(|(s, a)| !s.is_empty() && !a.is_empty())
        {
            if let Some(secret) = self.get(svc, acct)? {
                return Ok(Some(secret));
            }
        }
        for svc in ["com.exec.loop-mcp", "com.exec.runner", "com.exec.app"] {
            if let Some(secret) = self.get(svc, trimmed)? {
                return Ok(Some(secret));
            }
        }
        Ok(None)
    }

    pub(crate) fn capability_user_mcp(
        &self,
        service: &str,
        user_id: &str,
    ) -> Option<Result<Option<String>, ServiceError>> {
        if !cfg!(target_os = "linux") && !self.has_vault_file() {
            return None;
        }
        match self.get(service, user_id) {
            Ok(Some(v)) => Some(Ok(Some(v))),
            Ok(None) if cfg!(target_os = "linux") => Some(Ok(None)),
            Err(_) if cfg!(target_os = "linux") => Some(Err(user_mcp::unavailable())),
            _ => None,
        }
    }

    pub(crate) fn capability_set_user_mcp(
        &self,
        service: &str,
        user_id: &str,
        config: &str,
    ) -> Option<Result<(), ServiceError>> {
        cfg!(target_os = "linux").then(|| {
            self.set(service, user_id, (!config.is_empty()).then_some(config))
                .map_err(|_| user_mcp::unavailable())
        })
    }

    pub(crate) fn capability_api_key(
        &self,
        user_id: &str,
        harness_id: &str,
    ) -> Option<Result<Option<String>, String>> {
        if !cfg!(target_os = "linux") && !self.has_vault_file() {
            return None;
        }
        match self.get_harness_api_key(user_id, harness_id) {
            Ok(Some(secret)) => Some(Ok(Some(secret))),
            Ok(None) if cfg!(target_os = "linux") => Some(Ok(None)),
            Err(err) if cfg!(target_os = "linux") => Some(Err(err.code().to_string())),
            _ => None,
        }
    }

    pub(crate) fn capability_set_api_key(
        &self,
        service: &str,
        account: &str,
        api_key: Option<&str>,
        unavailable: fn() -> ServiceError,
    ) -> Option<Result<(), ServiceError>> {
        cfg!(target_os = "linux").then(|| {
            self.set(service, account, api_key)
                .map_err(|_| unavailable())
        })
    }
}
