//! Opaque identity of an authorized private-stream recipient.

/// A host issues this value only after authorizing the subscriber.
///
/// The value is intentionally opaque to domain callers. A desktop adapter may
/// construct it from an already-authorized webview identity, while a daemon
/// adapter will construct it from an authenticated connection identity.
#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub struct SubscriberId(String);

impl SubscriberId {
    /// Constructs a subscriber identity at a trusted host-adapter boundary.
    ///
    /// This is public because host adapters live in separate crates. It must
    /// never be called on an untrusted renderer or network-supplied value.
    pub fn from_authorized_host_id(id: String) -> Self {
        Self(id)
    }

    /// The host address used by its event delivery implementation.
    pub fn as_str(&self) -> &str {
        &self.0
    }
}
