//! `EXEC_OPT_*` switches read by the memory daemon, under the same contract as every other one:
//! unset or empty is the shipped default, `0` is off, `1` is on, anything else is off with one
//! diagnostic. The shared cases live in `packages/core/src/exec-protocol/lifecycle-switch.cases.json`.

/// Serve trajectory search from the external-content index once it has been built (RFC-B3).
pub const TRAJECTORY_SEARCH: &str = "EXEC_OPT_TRAJECTORY_SEARCH";
/// Also drop the standalone index. One way: there is no copy left to return to.
pub const TRAJECTORY_SEARCH_CUTOVER: &str = "EXEC_OPT_TRAJECTORY_SEARCH_CUTOVER";

/// Switches that ship on. None yet: both change stored data and need their own upgrade sign-off.
const DEFAULT_ON: [&str; 0] = [];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Switch {
    Off,
    On,
    Invalid,
}

pub fn parse(raw: Option<&str>, default_on: bool) -> Switch {
    match raw.map(str::trim) {
        None | Some("") if default_on => Switch::On,
        None | Some("") | Some("0") => Switch::Off,
        Some("1") => Switch::On,
        Some(_) => Switch::Invalid,
    }
}

pub fn enabled(name: &str) -> bool {
    let default_on = DEFAULT_ON.contains(&name);
    match parse(std::env::var(name).ok().as_deref(), default_on) {
        Switch::On => true,
        Switch::Off => false,
        Switch::Invalid => {
            tracing::warn!(target: "lifecycle", switch = name, "invalid lifecycle switch value; keeping previous lifecycle");
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_shared_contract_case_parses_the_same() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../../../packages/core/src/exec-protocol/lifecycle-switch.cases.json"
        );
        let doc: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(path).expect("cases file"))
                .expect("json");
        let cases = doc["cases"].as_array().expect("cases");
        assert!(cases.len() >= 20);
        for case in cases {
            let expected = match case["expect"].as_str().unwrap() {
                "on" => Switch::On,
                "off" => Switch::Off,
                _ => Switch::Invalid,
            };
            assert_eq!(
                parse(case["raw"].as_str(), case["defaultOn"].as_bool().unwrap()),
                expected,
                "{case}"
            );
        }
    }
}
