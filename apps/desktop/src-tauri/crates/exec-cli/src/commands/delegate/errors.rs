/// Stable machine-readable error prefix for delegated worker failures.
#[allow(dead_code)]
pub fn stable_error(code: &str, message: &str) -> String {
    format!("error[{code}]: {message}")
}

/// Stable error for an unknown delegation role, listing valid role IDs.
#[allow(dead_code)]
pub fn invalid_role_error(valid: &[&str]) -> String {
    if valid.is_empty() {
        stable_error("invalid_role", "unknown role")
    } else {
        stable_error(
            "invalid_role",
            &format!("unknown role (valid: {})", valid.join(", ")),
        )
    }
}
