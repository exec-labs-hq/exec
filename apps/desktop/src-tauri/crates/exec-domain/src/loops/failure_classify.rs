//! Naming what went wrong in an agent turn, from the error it reported.
//!
//! Only evidence the error itself carries is used. A connection reset means the
//! agent lost its provider, and says nothing about the person's internet. An
//! error that matches nothing is `agent_error`, with its own words shown.

use super::failure::PauseCode;

/// Most specific first, so "model not found: rate limit docs" is not a rate limit.
const RULES: &[(&[&str], PauseCode)] = &[
    (
        &[
            "context length",
            "context window",
            "maximum context",
            "too many tokens",
            "prompt is too long",
        ],
        PauseCode::ContextExceeded,
    ),
    (
        &[
            "model not found",
            "model_not_found",
            "does not exist",
            "unknown model",
            "model is not available",
            "no access to model",
        ],
        PauseCode::ModelUnavailable,
    ),
    (
        &[
            "rate limit",
            "rate_limit",
            "429",
            "too many requests",
            "quota",
            "usage limit",
        ],
        PauseCode::ProviderRateLimited,
    ),
    (
        &[
            "401",
            "403",
            "unauthorized",
            "not logged in",
            "not signed in",
            "invalid api key",
            "authentication",
            "api key",
        ],
        PauseCode::ProviderAuth,
    ),
    (
        &[
            "503",
            "502",
            "500",
            "overloaded",
            "service unavailable",
            "bad gateway",
            "internal server error",
        ],
        PauseCode::ProviderUnavailable,
    ),
    (
        &[
            "econnreset",
            "econnrefused",
            "etimedout",
            "connection reset",
            "connection refused",
            "connection closed",
            "network error",
            "timed out",
            "timeout",
            "fetch failed",
            "socket hang up",
            "enotfound",
        ],
        PauseCode::ProviderUnreachable,
    ),
];

pub fn classify_agent_error(text: &str) -> PauseCode {
    let lower = text.to_lowercase();
    RULES
        .iter()
        .find(|(needles, _)| needles.iter().any(|needle| lower.contains(needle)))
        .map_or(PauseCode::AgentError, |(_, code)| *code)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_known_failure_is_named_by_what_it_says() {
        for (text, code) in [
            (
                "Error: 429 Too Many Requests",
                PauseCode::ProviderRateLimited,
            ),
            (
                "You exceeded your current quota",
                PauseCode::ProviderRateLimited,
            ),
            ("401 Unauthorized: invalid API key", PauseCode::ProviderAuth),
            ("Not logged in. Run `codex login`", PauseCode::ProviderAuth),
            ("read ECONNRESET", PauseCode::ProviderUnreachable),
            (
                "request timed out after 60s",
                PauseCode::ProviderUnreachable,
            ),
            ("503 Service Unavailable", PauseCode::ProviderUnavailable),
            (
                "The model `gpt-9` does not exist",
                PauseCode::ModelUnavailable,
            ),
            (
                "This conversation exceeds the model's maximum context length",
                PauseCode::ContextExceeded,
            ),
            ("something nobody has seen before", PauseCode::AgentError),
            ("", PauseCode::AgentError),
        ] {
            assert_eq!(classify_agent_error(text), code, "{text}");
        }
    }

    #[test]
    fn a_context_error_that_mentions_a_rate_is_still_a_context_error() {
        assert_eq!(
            classify_agent_error("maximum context length exceeded (rate limit docs)"),
            PauseCode::ContextExceeded
        );
    }
}
