//! Non-secret, explicit stdio configuration for supported MCP clients.
use exec_mcp_protocol::external::ExternalPolicy;
use serde_json::{json, Value};
use std::path::Path;

pub(super) fn render(
    client: &str,
    binary: &Path,
    connection_id: &str,
    workspace_path: &str,
    policy: &ExternalPolicy,
) -> Option<Value> {
    let mut args = vec![
        "--connection".to_owned(),
        connection_id.into(),
        "--workspace".into(),
        workspace_path.into(),
        "--toolsets".into(),
        policy.toolsets.join(","),
    ];
    if !policy.allow_write && !policy.allow_external {
        args.push("--read-only".into());
    }
    let server = json!({"command":binary,"args":args});
    match client {
        "vscode" => {
            let mut server = server;
            server["type"] = json!("stdio");
            Some(json!({"servers":{"exec":server}}))
        }
        // Zed's current MCP configuration uses a string command and separate args.
        "zed" => {
            let mut server = server;
            server["env"] = json!({});
            Some(json!({"context_servers":{"exec":server}}))
        }
        "generic" | "cursor" | "claude_code" | "windsurf" | "antigravity" => {
            Some(json!({"mcpServers":{"exec":server}}))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn policy() -> ExternalPolicy {
        ExternalPolicy {
            toolsets: vec!["browser".into(), "memory".into()],
            allow_write: false,
            allow_external: false,
            personal_memory: false,
        }
    }
    #[test]
    fn every_supported_vendor_keeps_arguments_discrete_and_credentials_out_of_config() {
        for client in [
            "generic",
            "cursor",
            "claude_code",
            "windsurf",
            "antigravity",
            "vscode",
            "zed",
        ] {
            let config = render(
                client,
                Path::new("/Applications/Exec Dev/exec-mcp"),
                "mcp_public_id",
                "/workspace/with spaces",
                &policy(),
            )
            .unwrap();
            let wrapper = match client {
                "zed" => "context_servers",
                "vscode" => "servers",
                _ => "mcpServers",
            };
            let server = &config[wrapper]["exec"];
            assert_eq!(server["command"], "/Applications/Exec Dev/exec-mcp");
            assert_eq!(
                server["args"],
                json!([
                    "--connection",
                    "mcp_public_id",
                    "--workspace",
                    "/workspace/with spaces",
                    "--toolsets",
                    "browser,memory",
                    "--read-only"
                ])
            );
            let serialized = config.to_string();
            assert!(!serialized.contains("password"));
            assert!(!serialized.contains("token"));
        }
    }
    #[test]
    fn vscode_declares_stdio_and_zed_uses_its_own_settings_key() {
        let vscode = render(
            "vscode",
            Path::new("/exec-mcp"),
            "id",
            "/checkout",
            &policy(),
        )
        .unwrap();
        assert_eq!(vscode["servers"]["exec"]["type"], "stdio");
        let zed = render("zed", Path::new("/exec-mcp"), "id", "/checkout", &policy()).unwrap();
        assert!(zed["context_servers"]["exec"]["command"].is_string());
        assert!(render(
            "unknown",
            Path::new("/exec-mcp"),
            "id",
            "/checkout",
            &policy()
        )
        .is_none());
    }
}
