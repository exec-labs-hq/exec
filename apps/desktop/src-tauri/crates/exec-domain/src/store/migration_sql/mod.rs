//! SQL bodies of migrations too large to live inline in `migrations.rs`.
//!
//! Each file holds one `pub const`. The registry line and the frozen
//! fingerprint stay in `migrations.rs`.

pub(super) mod v61;
pub(super) mod v62;
pub(super) mod v63;
pub(super) mod v64;
pub(super) mod v65;
