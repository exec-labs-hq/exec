//! Discrete `execd` CLI subcommands (`runner`, `ssh-stdio`, `media`).

use std::io::{self, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::runner::enrollment::{claim_enrollment, PersistedEnrollment};
use crate::runner::identity::RunnerIdentity;
use crate::runner::ssh_bridge::run_ssh_stdio_cli;
use crate::secrets_file::EncryptedSecretVault;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunnerStatusOutput {
    pub runner_instance_id: String,
    pub public_key: String,
    pub key_fingerprint: String,
    pub version: &'static str,
    pub exec_version: &'static str,
    pub protocol_version: u32,
    pub enrolled: bool,
    pub enrollment_id: Option<String>,
    pub user_id: Option<String>,
    pub organization_id: Option<String>,
    pub host_id: Option<String>,
    pub lease_expires_at_ms: Option<i64>,
    pub revoked: bool,
    pub daemon_listening: bool,
}

pub fn try_dispatch_cli(args: &[String]) -> Option<i32> {
    match args.first()?.as_str() {
        "media" => Some(crate::linux_media::run_cli(&args[1..])),
        "runner" => Some(run_runner_cli(&args[1..])),
        "ssh-stdio" => Some(run_ssh_stdio_cli(&args[1..])),
        _ => None,
    }
}

pub(super) fn default_data_root() -> PathBuf {
    std::env::var("EXECD_DATA_ROOT")
        .map(PathBuf::from)
        .or_else(|_| std::env::var("HOME").map(|h| PathBuf::from(h).join(".local/share/exec/data")))
        .unwrap_or_else(|_| std::env::temp_dir().join("execd-runner"))
}

fn run_runner_cli(args: &[String]) -> i32 {
    let Some(sub) = args.first().map(String::as_str) else {
        tracing::error!(target: "runner", "missing runner subcommand");
        return 2;
    };
    let res = match sub {
        "status" => cmd_status(&args[1..]),
        "claim" => cmd_claim(&args[1..]),
        "secret-set" => cmd_secret_set(&args[1..]).map(|()| "{\"ok\":true}".to_owned()),
        _ => return 2,
    };
    match res {
        Ok(json) => {
            let _ = writeln!(io::stdout(), "{json}");
            0
        }
        Err(code) => {
            tracing::error!(target: "runner", subcommand = %sub, code = %code, "runner cli failed");
            1
        }
    }
}

fn cmd_status(args: &[String]) -> Result<String, String> {
    let mut data_root = None;
    let mut idx = 0;
    while idx < args.len() {
        if args[idx] == "--data-root" {
            idx += 1;
            data_root = args.get(idx).map(PathBuf::from);
        }
        idx += 1;
    }
    serde_json::to_string(&build_status(&data_root.unwrap_or_else(default_data_root))?)
        .map_err(|_| "encode_failed".to_string())
}

pub fn build_status(data_root: &Path) -> Result<RunnerStatusOutput, String> {
    let identity = RunnerIdentity::load_or_create(data_root)?;
    let enr = PersistedEnrollment::load(data_root)?;
    let daemon_listening = UnixStream::connect(data_root.join("execd.sock")).is_ok();
    let enrolled = enr.as_ref().is_some_and(|e| !e.revoked);
    Ok(RunnerStatusOutput {
        runner_instance_id: identity.runner_instance_id().to_owned(),
        public_key: identity.public_key_base64().to_owned(),
        key_fingerprint: identity.key_fingerprint().to_owned(),
        version: env!("CARGO_PKG_VERSION"),
        exec_version: env!("CARGO_PKG_VERSION"),
        protocol_version: exec_protocol::EXEC_PROTOCOL_VERSION,
        enrolled,
        enrollment_id: enr.as_ref().map(|e| e.enrollment_id.clone()),
        user_id: enr.as_ref().map(|e| e.user_id.clone()),
        organization_id: enr.as_ref().and_then(|e| e.organization_id.clone()),
        host_id: enr.as_ref().and_then(|e| e.host_id.clone()),
        lease_expires_at_ms: enr
            .as_ref()
            .filter(|e| !e.revoked)
            .map(|e| e.lease_expires_at_ms),
        revoked: enr.as_ref().is_some_and(|e| e.revoked),
        daemon_listening,
    })
}

fn cmd_claim(args: &[String]) -> Result<String, String> {
    let (mut data_root, mut api_url, mut enrollment_id, mut host_id, mut stdin_flag) =
        (None, None, None, None, false);
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--data-root" => {
                i += 1;
                data_root = args.get(i).map(PathBuf::from);
            }
            "--api-url" => {
                i += 1;
                api_url = args.get(i).cloned();
            }
            "--enrollment-id" => {
                i += 1;
                enrollment_id = args.get(i).cloned();
            }
            "--host-id" => {
                i += 1;
                host_id = args.get(i).cloned();
            }
            "--claim-code-stdin" => stdin_flag = true,
            _ => return Err("unknown_claim_arg".into()),
        }
        i += 1;
    }
    if !stdin_flag {
        return Err("claim_code_stdin_required".into());
    }
    let root = data_root.unwrap_or_else(default_data_root);
    let api = api_url.ok_or_else(|| "missing_api_url".to_string())?;
    let enr_id = enrollment_id.ok_or_else(|| "missing_enrollment_id".to_string())?;
    let mut raw_code = String::new();
    io::stdin()
        .take(512)
        .read_to_string(&mut raw_code)
        .map_err(|_| "stdin_read_failed".to_string())?;
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "runtime_unavailable".to_string())?;
    let identity = RunnerIdentity::load_or_create(&root)?;
    let claimed = rt.block_on(claim_enrollment(
        &root,
        &api,
        &enr_id,
        host_id.as_deref(),
        raw_code.trim(),
    ))?;
    Ok(serde_json::json!({
        "enrollmentId": claimed.enrollment_id,
        "runnerInstanceId": identity.runner_instance_id(),
        "userId": claimed.user_id,
        "organizationId": claimed.organization_id,
        "hostId": claimed.host_id,
        "identityGeneration": claimed.identity_generation,
        "leaseExpiresAtMs": claimed.lease_expires_at_ms,
    })
    .to_string())
}

fn cmd_secret_set(args: &[String]) -> Result<(), String> {
    let (mut data_root, mut service, mut account) = (None, None, None);
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--data-root" => {
                i += 1;
                data_root = args.get(i).map(PathBuf::from);
            }
            "--service" => {
                i += 1;
                service = args.get(i).cloned();
            }
            "--account" => {
                i += 1;
                account = args.get(i).cloned();
            }
            _ => return Err("unknown_secret_arg".into()),
        }
        i += 1;
    }
    let root = data_root.unwrap_or_else(default_data_root);
    let svc = service.ok_or_else(|| "missing_service".to_string())?;
    let acct = account.ok_or_else(|| "missing_account".to_string())?;
    let mut raw = String::new();
    io::stdin()
        .take(65_536)
        .read_to_string(&mut raw)
        .map_err(|_| "stdin_read_failed".to_string())?;
    EncryptedSecretVault::open(&root)
        .set(&svc, &acct, Some(raw.trim_end_matches(['\r', '\n'])))
        .map_err(|e| e.code().to_string())
}
