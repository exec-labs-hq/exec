mod envelope;
mod io;
mod status;

use std::time::Duration;

use serde::Deserialize;
use serde_json::Value;

use crate::commands::DelegateCommand;
use crate::identity::DelegatedIdentity;

const REPLY_SCHEMA: &str = "exec.reply/1";

pub(crate) fn execute(
    identity: &DelegatedIdentity,
    command: DelegateCommand,
    deadline: Duration,
) -> Result<String, String> {
    let worker_dir = identity
        .run_dir
        .as_deref()
        .ok_or_else(|| "this worker has an incomplete file-control identity".to_owned())?;
    let status = status::StatusFile::from_command(identity, &command)?;
    let request = envelope::build_request(identity, command)?;
    io::write_status(worker_dir, &status.to_json()?)?;
    io::write_request(worker_dir, &request.id, &request.to_json()?)?;
    let reply = io::wait_for_reply(worker_dir, &request.id, deadline)?;
    parse_reply(&request.id, &reply)
}

fn parse_reply(request_id: &str, bytes: &[u8]) -> Result<String, String> {
    let reply = serde_json::from_slice::<Reply>(bytes)
        .map_err(|_| "the daemon reply is malformed".to_owned())?;
    match reply {
        Reply::Success(reply)
            if reply.ok && reply.schema == REPLY_SCHEMA && reply.id == request_id =>
        {
            serde_json::to_string_pretty(&reply.result).map_err(|error| error.to_string())
        }
        Reply::Failure(reply)
            if !reply.ok && reply.schema == REPLY_SCHEMA && reply.id == request_id =>
        {
            if reply.error.code.is_empty()
                || reply.error.code.len() > 256
                || reply.error.message.is_empty()
                || reply.error.message.len() > 64 * 1024
            {
                return Err("the daemon reply is malformed".to_owned());
            }
            Err(format!(
                "error[{}]: {}",
                reply.error.code, reply.error.message
            ))
        }
        _ => Err("the daemon reply does not match this request".to_owned()),
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Reply {
    Success(SuccessReply),
    Failure(FailureReply),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SuccessReply {
    schema: String,
    id: String,
    ok: bool,
    result: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FailureReply {
    schema: String,
    id: String,
    ok: bool,
    error: ReplyError,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReplyError {
    code: String,
    message: String,
}

#[cfg(test)]
mod tests;
