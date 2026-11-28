use serde::Serialize;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NativeSession {
    pub token: String,
    pub expires_at: i64,
    pub generation: u64,
}

/// Acknowledges only the lifecycle values of one accepted native session commit.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClerkSessionReceipt {
    pub auth_epoch: u64,
    pub became_signed_in: bool,
}

pub use exec_domain::store::PublicUser;

#[derive(Clone)]
pub(super) struct ClerkSession {
    pub(super) token: String,
    pub(super) expires_at: i64,
    pub(super) generation: u64,
    pub(super) user: PublicUser,
}
