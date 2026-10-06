use std::fmt;

use base64::Engine as _;
use serde::{Deserialize, Deserializer, Serialize, Serializer};

use super::parse_journal_name;

/// A stable cursor emitted by a journal page and consumed by the next page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JournalCursor {
    pub(super) sequence: u32,
    pub(super) entry_name: String,
}

impl JournalCursor {
    /// Encode this cursor for a JSON request or response without exposing a
    /// filename as a structured renderer-controlled path.
    pub fn encode(&self) -> String {
        base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(format!("{}:{}", self.sequence, self.entry_name))
    }

    /// Decode a cursor previously emitted by [`JournalCursor::encode`].
    pub fn decode(encoded: &str) -> Result<Self, JournalCursorError> {
        let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(encoded)
            .map_err(|_| JournalCursorError::Malformed)?;
        let text = std::str::from_utf8(&bytes).map_err(|_| JournalCursorError::Malformed)?;
        let (sequence, name) = text.split_once(':').ok_or(JournalCursorError::Malformed)?;
        let sequence = sequence
            .parse::<u32>()
            .map_err(|_| JournalCursorError::Malformed)?;
        let parsed = parse_journal_name(name).ok_or(JournalCursorError::Malformed)?;
        if parsed.sequence != sequence {
            return Err(JournalCursorError::Malformed);
        }
        Ok(parsed.cursor())
    }

    pub(super) fn key(&self) -> (u32, &str) {
        (self.sequence, &self.entry_name)
    }
}

impl Serialize for JournalCursor {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        serializer.serialize_str(&self.encode())
    }
}

impl<'de> Deserialize<'de> for JournalCursor {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        let encoded = String::deserialize(deserializer)?;
        Self::decode(&encoded).map_err(serde::de::Error::custom)
    }
}

/// Why an untrusted journal cursor cannot be resumed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JournalCursorError {
    Malformed,
}

impl fmt::Display for JournalCursorError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("journal cursor is malformed")
    }
}

impl std::error::Error for JournalCursorError {}
