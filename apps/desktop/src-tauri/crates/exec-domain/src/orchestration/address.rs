//! Agent addresses: logical paths inside one orchestration tree.
//!
//! `/root` is the chat a person opened, and every worker below it adds one
//! `/<name>` segment. A path is a name, never a folder, so it means the same
//! thing wherever the agent runs. The tree is hub-and-spoke: the only agents
//! that may talk are a parent and its direct child.

use std::fmt;

use super::delegation_policy::MAX_DELEGATION_DEPTH;
use super::message::Relation;

/// The top of every tree.
pub const ROOT_PATH: &str = "/root";
/// The longest path text accepted.
pub const MAX_PATH_CHARS: usize = 128;
/// The longest segment: one letter plus 31 more.
pub const MAX_NAME_CHARS: usize = 32;

/// Why text is not an agent address.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AddressError {
    NotAPath,
    BadName,
    TooLong,
    TooDeep,
}

impl AddressError {
    pub const fn code(self) -> &'static str {
        match self {
            Self::NotAPath => "not_a_path",
            Self::BadName => "bad_name",
            Self::TooLong => "too_long",
            Self::TooDeep => "too_deep",
        }
    }
}

/// A valid agent address: `/root` and up to [`MAX_DELEGATION_DEPTH`] segments.
#[derive(Clone, PartialEq, Eq, Hash)]
pub struct AgentPath(String);

/// Whether `name` is one path segment: `[a-z][a-z0-9_]{0,31}`.
pub fn is_valid_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && name.len() <= MAX_NAME_CHARS
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

impl AgentPath {
    pub fn root() -> Self {
        Self(ROOT_PATH.to_string())
    }

    pub fn parse(text: &str) -> Result<Self, AddressError> {
        let rest = text.strip_prefix(ROOT_PATH).ok_or(AddressError::NotAPath)?;
        if text.len() > MAX_PATH_CHARS {
            return Err(AddressError::TooLong);
        }
        let mut depth = 0;
        if !rest.is_empty() {
            for segment in rest
                .strip_prefix('/')
                .ok_or(AddressError::NotAPath)?
                .split('/')
            {
                if !is_valid_name(segment) {
                    return Err(AddressError::BadName);
                }
                depth += 1;
            }
        }
        if depth > MAX_DELEGATION_DEPTH {
            return Err(AddressError::TooDeep);
        }
        Ok(Self(text.to_string()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// Segments below `/root`: 0 for the root itself.
    pub fn depth(&self) -> i64 {
        self.0.matches('/').count() as i64 - 1
    }

    pub fn is_root(&self) -> bool {
        self.depth() == 0
    }

    /// The last segment, or `None` for the root.
    pub fn name(&self) -> Option<&str> {
        (!self.is_root()).then(|| self.0.rsplit('/').next().unwrap_or_default())
    }

    /// The path one segment up, or `None` for the root.
    pub fn parent(&self) -> Option<Self> {
        let cut = self.0.rfind('/').filter(|_| !self.is_root())?;
        Some(Self(self.0[..cut].to_string()))
    }

    /// The path of a direct child called `name`, if that stays inside the limits.
    pub fn child(&self, name: &str) -> Result<Self, AddressError> {
        if !is_valid_name(name) {
            return Err(AddressError::BadName);
        }
        Self::parse(&format!("{}/{name}", self.0))
    }

    /// Whether `self` is a strict ancestor of `other`, at any distance.
    pub fn is_ancestor_of(&self, other: &Self) -> bool {
        other
            .0
            .strip_prefix(self.0.as_str())
            .is_some_and(|rest| rest.starts_with('/'))
    }

    /// What `self` is to `recipient`, when they are parent and child.
    ///
    /// Siblings, cousins, an ancestor further than a parent, and an agent
    /// itself have no relation, so the answer is `None` and nothing can be sent.
    pub fn relation_to(&self, recipient: &Self) -> Option<Relation> {
        if recipient.parent().as_ref() == Some(self) {
            Some(Relation::Parent)
        } else if self.parent().as_ref() == Some(recipient) {
            Some(Relation::Child)
        } else {
            None
        }
    }
}

impl fmt::Display for AgentPath {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl fmt::Debug for AgentPath {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "AgentPath({})", self.0)
    }
}
