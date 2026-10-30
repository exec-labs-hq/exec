//! Automatic registration may fill a proven absence, never replace a person's entry.
use serde_json::Value;

#[derive(Debug, PartialEq, Eq)]
pub(super) enum InstallPolicy {
    Absent,
    Preserve,
    SetupRequired,
}

pub(super) fn classify(stdout: &str, stderr: &str) -> InstallPolicy {
    if stdout.to_ascii_lowercase().contains("exec") || stderr.to_ascii_lowercase().contains("exec")
    {
        return InstallPolicy::Preserve;
    }
    if !stderr.trim().is_empty() {
        return InstallPolicy::SetupRequired;
    }
    let output = stdout.trim();
    if [
        "no mcp servers configured",
        "no mcp servers configured.",
        "no servers configured",
        "no servers configured.",
    ]
    .contains(&output.to_ascii_lowercase().as_str())
    {
        return InstallPolicy::Absent;
    }
    let Ok(value) = serde_json::from_str::<Value>(output) else {
        return InstallPolicy::SetupRequired;
    };
    if value.to_string().to_ascii_lowercase().contains("exec") {
        return InstallPolicy::Preserve;
    }
    let servers = value.get("mcpServers").or_else(|| value.get("servers"));
    match servers {
        Some(Value::Object(entries)) if entries.values().all(Value::is_object) => {
            InstallPolicy::Absent
        }
        Some(Value::Array(entries))
            if entries
                .iter()
                .all(|entry| entry.get("name").is_some_and(Value::is_string)) =>
        {
            InstallPolicy::Absent
        }
        _ => InstallPolicy::SetupRequired,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_recognized_absence_allows_installation() {
        for output in [
            r#"{"mcpServers":{}}"#,
            r#"{"servers":[{"name":"other"}]}"#,
            "No MCP servers configured.",
        ] {
            assert_eq!(classify(output, ""), InstallPolicy::Absent);
        }
        for output in [
            "",
            "[]",
            "{}",
            "something unexpected",
            r#"{"servers":[{}]}"#,
        ] {
            assert_eq!(classify(output, ""), InstallPolicy::SetupRequired);
        }
        assert_eq!(
            classify(r#"{"servers":[]}"#, "warning"),
            InstallPolicy::SetupRequired
        );
    }
    #[test]
    fn any_existing_exec_mention_prevents_replacement() {
        for output in [
            r#"{"mcpServers":{"exec":{"args":["--connection","id"]}}}"#,
            "EXEC disconnected",
            r#"{"mcpServers":{"e\u0078ec":{"args":["--connection","approved"]}}}"#,
            "unexpected exec details",
        ] {
            assert_eq!(classify(output, ""), InstallPolicy::Preserve);
        }
        assert_eq!(
            classify("", "Exec configuration unavailable"),
            InstallPolicy::Preserve
        );
    }
}
