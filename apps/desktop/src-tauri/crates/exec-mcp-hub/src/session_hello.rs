//! Bounded Hello admission and proof, shared by one hub session.
use crate::authority::{CanvasScope, CapabilityAuthority};
use crate::provider::Principal;
use exec_mcp_protocol::framing::{write_line, Line, LineReader};
use exec_mcp_protocol::hello::{HelloFrame, PrincipalRestriction, HELLO_VERSION};
use exec_mcp_protocol::limits::HELLO_TIMEOUT;
use exec_mcp_protocol::tool::ErrorCode;
use std::io::{self, ErrorKind, Write};
use std::time::Instant;

pub(crate) type Rejection = (ErrorCode, &'static str);

pub(crate) fn read_hello(
    input: &mut impl io::BufRead,
    lines: &mut LineReader,
    stopping: &dyn Fn() -> bool,
) -> Result<HelloFrame, Rejection> {
    const MALFORMED: Rejection = (ErrorCode::InvalidArguments, "Expected a hello.");
    let started = Instant::now();
    let bytes = loop {
        if stopping() || started.elapsed() > HELLO_TIMEOUT {
            return Err((ErrorCode::Timeout, "No hello arrived in time."));
        }
        match lines.read(input) {
            Ok(Line::Message(bytes)) => break bytes,
            Ok(Line::TooLarge | Line::Eof) => return Err(MALFORMED),
            Err(error) if is_poll_timeout(&error) => {}
            Err(_) => return Err(MALFORMED),
        }
    };
    match serde_json::from_slice::<HelloFrame>(&bytes) {
        Ok(HelloFrame::Hello { v, .. }) if v != HELLO_VERSION => Err((
            ErrorCode::InvalidArguments,
            "This Exec speaks a different version. Restart the agent.",
        )),
        Ok(hello @ HelloFrame::Hello { .. }) => Ok(hello),
        _ => Err(MALFORMED),
    }
}

/// Requested Canvas restriction has no listener or conversation fallback.
///
/// A token this hub cannot verify is refused rather than ignored, so an agent
/// never silently falls back to fewer tools than it was started with.
pub(crate) fn identify(
    hello: &HelloFrame,
    authority: Option<&dyn CapabilityAuthority>,
    listener: Principal,
) -> Result<Principal, Rejection> {
    let HelloFrame::Hello {
        token,
        required_principal,
        external,
        ..
    } = hello
    else {
        return Err(REFUSED);
    };
    if *required_principal == Some(PrincipalRestriction::Canvas) {
        if external.is_some() {
            return Err(REFUSED);
        }
        return canvas(token.as_deref(), authority);
    }
    if *required_principal == Some(PrincipalRestriction::External) {
        let request = external
            .as_ref()
            .filter(|request| request.valid())
            .ok_or(EXTERNAL_REFUSED)?;
        let owner = authority.ok_or(EXTERNAL_REFUSED)?;
        let token = token.as_deref().ok_or(EXTERNAL_REFUSED)?;
        let Some(scope) = owner.verify_external(request, token) else {
            return if owner.awaiting_external_native(request, token) {
                Err(EXTERNAL_WAITING)
            } else {
                Err(EXTERNAL_REFUSED)
            };
        };
        if !owner.still_valid_external(&scope) {
            // Verification may have allocated an owner just before revocation.
            // No session guard exists until identify succeeds.
            owner.session_ended_external(&scope);
            return Err(EXTERNAL_REFUSED);
        }
        return Ok(Principal::ExternalClient(scope));
    }
    if external.is_some() {
        return Err(REFUSED);
    }
    let Some(token) = token else {
        return match listener {
            Principal::Canvas(_) | Principal::ExternalClient(_) => Err(REFUSED),
            ordinary => Ok(ordinary),
        };
    };
    let authority = authority.ok_or(REFUSED)?;
    // Canonical 12.2: Canvas is verified FIRST. A verified Canvas scope is
    // rechecked and, when stale, refused with no conversation fallback; only a
    // token Canvas does not know may use the existing conversation check.
    if let Some(scope) = authority.verify_canvas(token) {
        return live_canvas(scope, authority);
    }
    if let Some(scope) = authority.verify_terminal(token) {
        return authority
            .still_valid_terminal(&scope)
            .then_some(Principal::Terminal(scope))
            .ok_or(REFUSED);
    }
    authority
        .verify(token)
        .map(Principal::Conversation)
        .ok_or(REFUSED)
}

fn live_canvas(
    scope: CanvasScope,
    authority: &dyn CapabilityAuthority,
) -> Result<Principal, Rejection> {
    if !authority.still_valid_canvas(&scope) {
        return Err(REFUSED);
    }
    Ok(Principal::Canvas(scope))
}

const REFUSED: Rejection = (
    ErrorCode::NotAllowed,
    "This session's access is not valid. Restart the agent from Exec.",
);

/// An app connected from outside Exec has no Exec agent to restart. Its connection was disconnected
/// or expired, so the person has to approve a new one before the app can reconnect.
const EXTERNAL_WAITING: Rejection = (
    ErrorCode::ExecUnavailable,
    "Exec is waiting for its desktop session. Open Exec, then try again.",
);

const EXTERNAL_REFUSED: Rejection = (
    ErrorCode::NotAllowed,
    "This connection is no longer active. Reconnect it in Exec settings, then restart your app.",
);

fn canvas(
    token: Option<&str>,
    authority: Option<&dyn CapabilityAuthority>,
) -> Result<Principal, Rejection> {
    let authority = authority.ok_or(REFUSED)?;
    let scope = authority
        .verify_canvas(token.ok_or(REFUSED)?)
        .ok_or(REFUSED)?;
    live_canvas(scope, authority)
}

pub(crate) fn welcome(
    principal: &Principal,
    authority: Option<&dyn CapabilityAuthority>,
) -> Result<HelloFrame, Rejection> {
    let proof = match principal {
        Principal::Canvas(scope) => {
            if !authority.is_some_and(|owner| owner.still_valid_canvas(scope)) {
                return Err(REFUSED);
            }
            Some(PrincipalRestriction::Canvas)
        }
        Principal::ExternalClient(scope) => {
            if !authority.is_some_and(|owner| owner.still_valid_external(scope)) {
                return Err(REFUSED);
            }
            Some(PrincipalRestriction::External)
        }
        Principal::Terminal(scope) => {
            if !authority.is_some_and(|owner| owner.still_valid_terminal(scope)) {
                return Err(REFUSED);
            }
            None
        }
        _ => None,
    };
    Ok(HelloFrame::Welcome {
        v: HELLO_VERSION,
        principal: proof,
    })
}

pub(crate) fn reject(writer: &mut impl Write, (code, message): Rejection) -> io::Result<()> {
    let rejected = HelloFrame::Rejected {
        code,
        message: message.to_owned(),
    };
    write_line(writer, &rejected)
}

pub(crate) fn is_poll_timeout(error: &io::Error) -> bool {
    matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut)
}
