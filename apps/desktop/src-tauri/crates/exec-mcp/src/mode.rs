//! Startup restrictions are explicit values, never mutable process-wide mode.
use std::ffi::OsString;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Scope {
    Ordinary,
    CanvasOnly,
}

pub(crate) enum RelayMode {
    Ordinary,
    CanvasOnly { token: String },
    External(crate::external::ExternalMode),
}

pub(crate) fn parse_scope(args: impl IntoIterator<Item = OsString>) -> Result<Scope, String> {
    let mut scope = Scope::Ordinary;
    for arg in args {
        if arg == "--canvas-only" && scope == Scope::Ordinary {
            scope = Scope::CanvasOnly;
        } else {
            return Err("Unknown or repeated exec-mcp argument.".into());
        }
    }
    Ok(scope)
}

/// The environment name that restricts a stub registered WITHOUT `--canvas-only` (the persistent
/// per-user registration of terminal CLIs). A per-run launcher sets it with the Canvas token so a
/// scrubbed environment can never fall back to the ordinary tools.
pub(crate) const CANVAS_ONLY_ENV: &str = "EXEC_MCP_CANVAS_ONLY";

/// The environment can only narrow the scope: exactly `1` selects Canvas-only, anything else keeps it.
pub(crate) fn scope_with_environment(scope: Scope, flag: Option<&str>) -> Scope {
    if flag == Some("1") {
        Scope::CanvasOnly
    } else {
        scope
    }
}

pub(crate) fn valid_token(token: &str) -> bool {
    !token.is_empty()
        && token.len() <= 256
        && token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

impl RelayMode {
    pub(crate) fn from_scope(scope: Scope, token: Option<String>) -> Result<Self, String> {
        match scope {
            Scope::Ordinary => Ok(Self::Ordinary),
            Scope::CanvasOnly => {
                let token = token
                    .filter(|token| valid_token(token))
                    .ok_or_else(|| Self::access_error().to_owned())?;
                Ok(Self::CanvasOnly { token })
            }
        }
    }

    pub(crate) fn validate(&self) -> Result<(), String> {
        match self {
            Self::Ordinary | Self::External(_) => Ok(()),
            Self::CanvasOnly { token } if valid_token(token) => Ok(()),
            _ => Err(Self::access_error().into()),
        }
    }

    pub(crate) fn canvas_only(&self) -> bool {
        matches!(self, Self::CanvasOnly { .. })
    }

    pub(crate) fn access_error() -> &'static str {
        "Canvas session access is unavailable. Restart the agent from Exec."
    }
}
