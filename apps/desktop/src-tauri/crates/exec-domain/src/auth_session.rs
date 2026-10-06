//! Active-account authority independent of any Console connection.

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AccountLease {
    pub user_id: String,
    pub epoch: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AccountError {
    Unavailable,
    SignedOut,
    Changed,
    Invalid,
}

/// Read the secure native record again at every admission/effect boundary.
/// The lease is evidence to revalidate, never an enduring authorization grant.
pub trait AuthSessionPort: Send + Sync {
    fn current_account(&self) -> Result<Option<AccountLease>, AccountError>;

    fn require(&self, user_id: &str) -> Result<AccountLease, AccountError> {
        let account = self.current_account()?.ok_or(AccountError::SignedOut)?;
        if account.user_id != user_id {
            return Err(AccountError::Changed);
        }
        Ok(account)
    }

    fn validate(&self, lease: &AccountLease) -> Result<(), AccountError> {
        if self.require(&lease.user_id)? != *lease {
            return Err(AccountError::Changed);
        }
        Ok(())
    }
}
