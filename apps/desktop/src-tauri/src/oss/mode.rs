//! Process-wide Open-Source Mode switch and secret masking.
//!
//! Release builds seal the mode at compile time (`EXEC_OSS_MODE` at `cargo build`), so a packaged
//! commercial binary can never be flipped into OSS mode, which would swap authentication and switch
//! off metrics and usage sync, by whatever environment launches it. Debug builds also honor the
//! runtime variable so local development and QA need no rebuild.

/// Parse `EXEC_OSS_MODE` strictly: only trimmed `"1"` or `"true"` (ASCII case-insensitive) enable OSS mode.
pub fn parse_oss_mode(raw: Option<&str>) -> bool {
    raw.is_some_and(|value| {
        let trimmed = value.trim();
        trimmed.eq_ignore_ascii_case("1") || trimmed.eq_ignore_ascii_case("true")
    })
}

#[cfg(test)]
thread_local! {
    static TEST_OSS_MODE: std::cell::Cell<Option<bool>> = const { std::cell::Cell::new(None) };
}

#[cfg(test)]
pub(crate) fn with_test_oss_mode<T>(override_mode: Option<bool>, f: impl FnOnce() -> T) -> T {
    struct Guard(Option<bool>);
    impl Drop for Guard {
        fn drop(&mut self) {
            TEST_OSS_MODE.with(|cell| cell.set(self.0));
        }
    }
    let previous = TEST_OSS_MODE.with(|cell| cell.replace(override_mode));
    let _guard = Guard(previous);
    f()
}

/// Release: the value baked in when this binary was compiled. The runtime environment is ignored.
#[cfg(not(debug_assertions))]
fn configured_mode() -> bool {
    parse_oss_mode(option_env!("EXEC_OSS_MODE"))
}

/// Debug: the runtime variable wins so a developer can toggle modes without rebuilding.
#[cfg(debug_assertions)]
fn configured_mode() -> bool {
    match std::env::var("EXEC_OSS_MODE") {
        Ok(value) => parse_oss_mode(Some(&value)),
        Err(_) => parse_oss_mode(option_env!("EXEC_OSS_MODE")),
    }
}

pub fn is_oss_mode() -> bool {
    #[cfg(test)]
    if let Some(override_mode) = TEST_OSS_MODE.with(|cell| cell.get()) {
        return override_mode;
    }
    configured_mode()
}

/// Shortest key whose last four characters may be shown. A shorter key would give away too large a
/// share of the secret (half of an 8 character key), so it is fully masked instead.
const MIN_LEN_FOR_SUFFIX: usize = 16;

/// Mask a secret for UI display without exposing a meaningful part of it: `"****"` plus the last four
/// characters when the key has at least 16 characters, and a fixed `"********"` otherwise.
pub fn masked_hint(secret: &str) -> String {
    let trimmed = secret.trim();
    let char_count = trimmed.chars().count();
    if char_count >= MIN_LEN_FOR_SUFFIX {
        let tail: String = trimmed.chars().skip(char_count - 4).collect();
        format!("****{tail}")
    } else {
        "********".to_owned()
    }
}
