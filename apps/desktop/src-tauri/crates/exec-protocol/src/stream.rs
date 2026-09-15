//! Lane B exports from generated protocol types.
//!
//! M6 supplies the state machine and bounded queues. Keeping those runtime
//! concerns out of this crate preserves one transport contract for both pipes.

pub use crate::generated::{
    StreamCancel, StreamClientFrame, StreamEvent, StreamHello, StreamHelloAck, StreamHelloRejected,
    StreamRequest, StreamResume, StreamServerFrame, StreamSubscribe, StreamSubscribed,
    StreamTerminal,
};
