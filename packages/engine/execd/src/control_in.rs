//! What arrives on stdin: the reader thread and the `hello` handshake.
//!
//! Kept apart from the control loop so the loop holds only engine wiring. The reader thread is
//! the sole owner of stdin; it parses frames and forwards typed events, so a partial read never
//! blocks the control loop.

use std::sync::mpsc;

use crate::output::Outbox;
use crate::protocol::{encode_control_out, ControlIn, ControlOut, WireIn, PROTOCOL_VERSION};

/// Everything that arrives from stdin, pre-parsed by the reader thread.
pub(crate) enum InEvent {
    Msg(WireIn),
    /// Malformed message - reported to the core, engine keeps running.
    Bad(String),
    /// stdin closed (core died or finished) - treated as shutdown.
    Eof,
}

/// Start the stdin reader and return its event stream.
pub(crate) fn spawn_reader() -> mpsc::Receiver<InEvent> {
    let (in_tx, in_rx) = mpsc::sync_channel::<InEvent>(128);
    std::thread::spawn(move || {
        let stdin = std::io::stdin();
        let mut r = stdin.lock();
        loop {
            match crate::protocol::read_msg(&mut r) {
                Ok(Some((t, payload))) => {
                    let ev = match crate::protocol::parse_wire_in(t, &payload) {
                        Ok(msg) => InEvent::Msg(msg),
                        Err(e) => InEvent::Bad(e),
                    };
                    if in_tx.send(ev).is_err() {
                        break;
                    }
                }
                Ok(None) => {
                    let _ = in_tx.send(InEvent::Eof);
                    break;
                }
                Err(e) => {
                    // A torn stream cannot be resynchronized - bail out.
                    let _ = in_tx.send(InEvent::Bad(format!("protocol stream broken: {e}")));
                    let _ = in_tx.send(InEvent::Eof);
                    break;
                }
            }
        }
    });
    in_rx
}

/// Wait for the core's `hello`. `Err(code)` is the process exit code; the caller tears down.
pub(crate) fn await_hello(in_rx: &mpsc::Receiver<InEvent>, out_tx: &Outbox) -> Result<(), i32> {
    loop {
        match in_rx.recv() {
            Ok(InEvent::Msg(WireIn::Control(ControlIn::Hello { v }))) => {
                if v != PROTOCOL_VERSION {
                    let _ = out_tx.send(encode_control_out(&ControlOut::Error {
                        message: format!(
                            "protocol version mismatch: core speaks v{v}, engine speaks v{PROTOCOL_VERSION}"
                        ),
                        play: None,
                    }));
                    return Err(2);
                }
                return Ok(());
            }
            Ok(InEvent::Msg(_)) => {
                let _ = out_tx.send(encode_control_out(&ControlOut::Error {
                    message: "expected hello as first message".into(),
                    play: None,
                }));
            }
            Ok(InEvent::Bad(e)) => {
                let _ = out_tx.send(encode_control_out(&ControlOut::Error {
                    message: e,
                    play: None,
                }));
            }
            Ok(InEvent::Eof) | Err(_) => return Err(0),
        }
    }
}
