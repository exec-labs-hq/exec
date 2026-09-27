//! MCP protocol version negotiation.

/// Protocol versions this server speaks, newest first.
pub const SUPPORTED: [&str; 3] = ["2025-06-18", "2025-03-26", "2024-11-05"];

/// The version to answer an `initialize` with: the client's own when it is
/// supported, otherwise the newest this server speaks (per the MCP lifecycle,
/// the client then decides whether it can continue).
pub fn negotiate(requested: Option<&str>) -> &'static str {
    requested
        .and_then(|requested| SUPPORTED.iter().find(|version| **version == requested))
        .copied()
        .unwrap_or(SUPPORTED[0])
}

#[cfg(test)]
mod tests {
    use super::{negotiate, SUPPORTED};

    #[test]
    fn a_supported_version_is_echoed() {
        for version in SUPPORTED {
            assert_eq!(negotiate(Some(version)), version);
        }
    }

    #[test]
    fn an_unknown_or_missing_version_gets_the_newest() {
        assert_eq!(negotiate(Some("1999-01-01")), SUPPORTED[0]);
        assert_eq!(negotiate(None), SUPPORTED[0]);
    }
}
