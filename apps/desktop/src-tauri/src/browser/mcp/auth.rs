use tiny_http::Request;

use super::state::BrowserMcpState;

/// Require the app-run Bearer token on every MCP request.
pub(super) fn authorized(request: &Request, state: &BrowserMcpState) -> bool {
    let supplied = request
        .headers()
        .iter()
        .find(|header| header.field.equiv("Authorization"))
        .map(|header| header.value.as_str());
    bearer_matches(supplied, state.token())
}

fn bearer_matches(supplied: Option<&str>, expected: Option<&str>) -> bool {
    let Some(expected) = expected else {
        return false;
    };
    let Some(supplied) = supplied.and_then(|value| value.strip_prefix("Bearer ")) else {
        return false;
    };
    constant_time_equal(supplied.as_bytes(), expected.as_bytes())
}

fn constant_time_equal(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    left.iter()
        .zip(right)
        .fold(0_u8, |difference, (left, right)| {
            difference | (left ^ right)
        })
        == 0
}

#[cfg(test)]
mod tests {
    use super::{bearer_matches, constant_time_equal};

    #[test]
    fn compares_equal_and_different_bearers() {
        assert!(constant_time_equal(b"browser-token", b"browser-token"));
        assert!(!constant_time_equal(b"browser-token", b"browser-t0ken"));
        assert!(!constant_time_equal(b"browser-token", b"browser"));
    }

    #[test]
    fn bearer_authorization_requires_one_correct_bearer_value() {
        assert!(!bearer_matches(None, Some("browser-token")));
        assert!(!bearer_matches(
            Some("Basic browser-token"),
            Some("browser-token")
        ));
        assert!(!bearer_matches(
            Some("Bearer browser-t0ken"),
            Some("browser-token")
        ));
        assert!(!bearer_matches(Some("Bearer browser-token"), None));
        assert!(bearer_matches(
            Some("Bearer browser-token"),
            Some("browser-token")
        ));
    }
}
