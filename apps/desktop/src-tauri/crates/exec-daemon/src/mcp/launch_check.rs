//! Read-only grant verification for a bundled relay whose daemon is down.

use exec_domain::store::Store;
use exec_domain::{Clock, SystemClock};
use exec_mcp_protocol::external::ExternalRequest;
use std::io::{self, Read};
use std::path::Path;

use crate::accounts::AccountAuthority;

const CHECK_COMMAND: &str = "verify-mcp-launch";

pub fn try_cli(args: &[String]) -> Option<i32> {
    (args.first()?.as_str() == CHECK_COMMAND)
        .then(|| i32::from(!verified(&args[1..], io::stdin().lock())))
}

pub(super) fn verified(args: &[String], credential: impl Read) -> bool {
    let [data_root, connection_id, workspace_path, toolsets, read_only] = args else {
        return false;
    };
    let read_only = match read_only.as_str() {
        "0" => false,
        "1" => true,
        _ => return false,
    };
    let request = ExternalRequest {
        connection_id: connection_id.to_owned(),
        workspace_path: workspace_path.to_owned(),
        toolsets: toolsets.split(',').map(str::to_owned).collect(),
        read_only,
    };
    if !request
        .toolsets
        .iter()
        .any(|name| matches!(name.as_str(), "canvas" | "video"))
    {
        return false;
    }
    let mut token = String::new();
    if credential.take(257).read_to_string(&mut token).is_err() {
        return false;
    }
    let data_root = Path::new(data_root);
    let Some(account) = AccountAuthority::persisted_lease(data_root) else {
        return false;
    };
    let Some(request) =
        super::external::open_request(&request, &token, account.clone(), SystemClock.now_millis())
    else {
        return false;
    };
    Store::verify_external_grant_on_disk(&data_root.join("exec.db"), &request).is_ok()
        && AccountAuthority::persisted_lease(data_root).as_ref() == Some(&account)
}
