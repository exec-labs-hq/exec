//! Protocol versioning for exec-memoryd.

pub const MEMORY_PROTOCOL_VERSION: u32 = 10;

pub fn is_compatible(version: u32) -> bool {
    version == MEMORY_PROTOCOL_VERSION
}
