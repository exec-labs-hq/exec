//! Plain-English human failure classification for Settings > Agents connection
//! verification. Never emits JSON, HTTP status codes, RPC error codes, or
//! internal architecture jargon.

use super::connection_check::HarnessConnectionCheck;

pub(crate) fn timeout_check(
    harness_id: &str,
    display_name: &str,
    latency_ms: u64,
) -> HarnessConnectionCheck {
    HarnessConnectionCheck {
        harness_id: harness_id.to_owned(),
        status: "unavailable",
        ok: false,
        headline: format!("{display_name} didn't respond in time"),
        message: format!(
            "{display_name} took too long to answer the test request. Check your internet connection or try again in a moment."
        ),
        suggested_action: Some("retry"),
        model_used: None,
        latency_ms,
        checked_at_ms: chrono::Utc::now().timestamp_millis(),
    }
}
pub(crate) fn classify_human_connection_failure(
    harness_id: &str,
    display_name: &str,
    raw_code: &str,
    raw_message: &str,
    has_api_key: bool,
    latency_ms: u64,
) -> HarnessConnectionCheck {
    let combined = format!("{raw_code} {raw_message}").to_ascii_lowercase();
    let checked_at_ms = chrono::Utc::now().timestamp_millis();
    let explicit_auth = has_status(&combined, "401")
        || contains_any(
            &raw_message.to_ascii_lowercase(),
            &[
                "oauth",
                "session expired",
                "not logged in",
                "invalid_api_key",
                "failed to authenticate",
                "unauthorized",
            ],
        );

    if has_status(&combined, "402")
        || contains_any(
            &combined,
            &[
                "payment required",
                "credit balance",
                "insufficient_quota",
                "insufficient quota",
                "insufficient balance",
                "card declined",
                "upgrade your plan",
                "plan does not include",
                "does not have access",
            ],
        )
        || (!explicit_auth
            && contains_any(
                &combined,
                &[
                    "billing",
                    "credits",
                    "payment method",
                    "subscription_required",
                ],
            ))
    {
        return HarnessConnectionCheck {
            harness_id: harness_id.to_owned(),
            status: "billing_required",
            ok: false,
            headline: "Billing or plan needs attention".into(),
            message: format!(
                "{display_name} couldn't run a test request because your active plan, credits, or payment method needs attention. Update your billing or subscription in your {display_name} account, then try again."
            ),
            suggested_action: Some("billing"),
            model_used: None,
            latency_ms,
            checked_at_ms,
        };
    }

    if has_status(&combined, "401")
        || contains_any(
            &combined,
            &[
                "needs_sign_in",
                "needssignin",
                "oauth",
                "session expired",
                "failed to authenticate",
                "authentication",
                "api key",
                "invalid_api_key",
                "unauthorized",
                "not logged in",
                "sign in",
                "login",
            ],
        )
    {
        let auth_guidance = if has_api_key {
            format!(
                "Your {display_name} account isn't signed in or your session expired. Sign in to {display_name} or update your API key below, then verify again."
            )
        } else {
            format!(
                "Your {display_name} account isn't signed in or your session expired. Click Sign in to connect your {display_name} account, then verify again."
            )
        };
        return HarnessConnectionCheck {
            harness_id: harness_id.to_owned(),
            status: "sign_in_required",
            ok: false,
            headline: format!("Sign in to {display_name} to continue"),
            message: auth_guidance,
            suggested_action: Some("sign_in"),
            model_used: None,
            latency_ms,
            checked_at_ms,
        };
    }

    if has_status(&combined, "429")
        || contains_any(
            &combined,
            &[
                "capacity_exhausted",
                "capacityexhausted",
                "rate limit",
                "rate_limit",
                "too many requests",
                "usage limit",
                "usage cap",
            ],
        )
    {
        return HarnessConnectionCheck {
            harness_id: harness_id.to_owned(),
            status: "quota_exceeded",
            ok: false,
            headline: "Usage limit reached".into(),
            message: format!(
                "You've reached the current usage or rate limit on your {display_name} account. Wait a moment or check your plan limits, then try again."
            ),
            suggested_action: Some("retry"),
            model_used: None,
            latency_ms,
            checked_at_ms,
        };
    }

    if contains_any(&combined, &["not_installed", "notinstalled", "enoent"]) {
        return HarnessConnectionCheck {
            harness_id: harness_id.to_owned(),
            status: "not_installed",
            ok: false,
            headline: format!("{display_name} isn't installed on this Mac"),
            message: format!(
                "Install {display_name} first, then return here to sign in and enable it."
            ),
            suggested_action: Some("install"),
            model_used: None,
            latency_ms,
            checked_at_ms,
        };
    }

    if contains_any(
        &combined,
        &[
            "no provider",
            "model not found",
            "not supported",
            "no models",
            "configure",
        ],
    ) {
        return HarnessConnectionCheck {
            harness_id: harness_id.to_owned(),
            status: "configuration_error",
            ok: false,
            headline: format!("Finish setting up {display_name}"),
            message: format!(
                "{display_name} is installed, but its provider or default model isn't set up yet. Click Sign in to configure a provider, then try again."
            ),
            suggested_action: Some("sign_in"),
            model_used: None,
            latency_ms,
            checked_at_ms,
        };
    }

    HarnessConnectionCheck {
        harness_id: harness_id.to_owned(),
        status: "unavailable",
        ok: false,
        headline: format!("Couldn't connect to {display_name}"),
        message: format!(
            "{display_name} couldn't complete a test request right now. Check your sign-in and internet connection, then try again."
        ),
        suggested_action: Some("retry"),
        model_used: None,
        latency_ms,
        checked_at_ms,
    }
}

fn contains_any(haystack: &str, needles: &[&str]) -> bool {
    needles.iter().any(|needle| haystack.contains(needle))
}

fn has_status(message: &str, status: &str) -> bool {
    message
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .any(|word| word == status)
}

#[cfg(test)]
#[path = "connection_check_tests.rs"]
mod tests;
