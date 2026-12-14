use sha2::{Digest, Sha256};
use std::path::Path;

const BUNDLE_IDENTIFIER: &str = "com.exec.app";
const OSS_EXIT_SECONDS: u64 = 50;

pub(super) fn label_for(data: &Path) -> String {
    let identity = format!("{:x}", Sha256::digest(data.as_os_str().as_encoded_bytes()));
    format!("{BUNDLE_IDENTIFIER}.execd.{}", &identity[..16])
}

pub(super) fn target_for(data: &Path, uid: u32) -> String {
    format!("gui/{uid}/{}", label_for(data))
}

pub(super) struct LaunchSpec {
    pub(super) label: String,
    pub(super) target: String,
    pub(super) plist: String,
}
impl LaunchSpec {
    pub(super) fn new(
        binary: &Path,
        data: &Path,
        home: &Path,
        uid: u32,
        build: &str,
        oss: bool,
    ) -> Self {
        let label = label_for(data);
        let target = format!("gui/{uid}/{label}");
        let exit_seconds = if oss { OSS_EXIT_SECONDS } else { 25 };
        let mcp = binary.with_file_name("exec-mcp");
        let socket = data.join(exec_daemon::mcp::SOCKET_NAME);
        let search_path = format!("{}/.local/bin:{}/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", home.display(), home.display());
        let program = xml(&binary.to_string_lossy());
        let data = xml(&data.to_string_lossy());
        let home = xml(&home.to_string_lossy());
        // launchd starts execd independently. Associate its Developer ID-signed
        // executable with the same-team app for macOS privacy attribution.
        // ProcessType=Interactive avoids macOS QOS_CLASS_BACKGROUND / IOPOL_THROTTLE
        // disk I/O throttling on execd and its child processes (git worktrees, agents, builds).
        let plist = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>{label}</string>
<key>AssociatedBundleIdentifiers</key><array><string>{BUNDLE_IDENTIFIER}</string></array>
<key>ProgramArguments</key><array><string>{program}</string><string>--data-root</string><string>{data}</string><string>--home-root</string><string>{home}</string></array>
<key>EnvironmentVariables</key><dict><key>EXEC_MCP_COMMAND</key><string>{mcp}</string><key>EXEC_MCP_SOCKET</key><string>{socket}</string><key>HOME</key><string>{home}</string><key>PATH</key><string>{search_path}</string><key>EXEC_DAEMON_BUILD_ID</key><string>{build}</string></dict>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>LimitLoadToSessionType</key><string>Aqua</string>
<key>ProcessType</key><string>Interactive</string>
<key>ThrottleInterval</key><integer>10</integer><key>ExitTimeOut</key><integer>{exit_seconds}</integer>
</dict></plist>
"#,
            build = xml(build),
            search_path = xml(&search_path),
            mcp = xml(&mcp.to_string_lossy()),
            socket = xml(&socket.to_string_lossy())
        );
        Self {
            label,
            target,
            plist,
        }
    }
}
fn xml(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace(char::from(39), "&apos;")
}
