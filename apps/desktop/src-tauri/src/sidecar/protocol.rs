//! Thin runtime helpers around schema-generated sidecar protocol bindings.
//! Message structs/enums come from `protocol.schema.json` via `build.rs`.

#![allow(
    clippy::clone_on_copy,
    clippy::enum_variant_names,
    clippy::large_enum_variant
)]

include!(concat!(env!("OUT_DIR"), "/protocol.generated.rs"));
include!("protocol_version.generated.rs");

// Stable domain names used by the bridge; Typify derives names from the
// containing schema property for these inline string unions.
pub type WorkerRole = TaskViewWorkerRole;
pub type WorkerToolPolicy = TaskViewToolPolicy;
pub type MergeState = MergeViewState;

fn record(value: serde_json::Value) -> StringUnknownRecord {
    StringUnknownRecord(value.as_object().cloned().unwrap_or_default())
}

/// Constructors keep discriminant literals out of bridge call sites. Typify
/// validates them on decode; generation currently represents `const` strings
/// as fields when constructing outgoing structs.
pub mod host {
    use super::*;
    macro_rules! empty {
        ($name:ident, $variant:ident, $message:ident, $tag:literal) => {
            pub fn $name() -> HostToSidecar {
                HostToSidecar::$variant($message { t: $tag.into() })
            }
        };
    }
    macro_rules! targeted_empty {
        ($name:ident, $variant:ident, $message:ident, $tag:literal) => {
            pub fn $name() -> HostToSidecar {
                HostToSidecar::$variant($message {
                    t: $tag.into(),
                    session_id: None,
                })
            }
        };
    }
    empty!(auth_cleared, AuthClearedMsg, AuthClearedMsg, "auth_cleared");
    empty!(
        release_voice,
        ReleaseVoiceMsg,
        ReleaseVoiceMsg,
        "release_voice"
    );
    targeted_empty!(talk_key, TalkKeyMsg, TalkKeyMsg, "talk_key");
    targeted_empty!(ptt_start, PttStartMsg, PttStartMsg, "ptt_start");
    targeted_empty!(ptt_stop, PttStopMsg, PttStopMsg, "ptt_stop");
    targeted_empty!(
        reset_session,
        ResetSessionMsg,
        ResetSessionMsg,
        "reset_session"
    );
    targeted_empty!(lock_start, LockStartMsg, LockStartMsg, "lock_start");
    targeted_empty!(lock_stop, LockStopMsg, LockStopMsg, "lock_stop");
    empty!(
        memory_get_stats,
        MemoryGetStatsMsg,
        MemoryGetStatsMsg,
        "memory_get_stats"
    );
    targeted_empty!(interrupt, InterruptMsg, InterruptMsg, "interrupt");
    targeted_empty!(barge_in, BargeInMsg, BargeInMsg, "barge_in");
    empty!(shutdown, ShutdownMsg, ShutdownMsg, "shutdown");

    pub fn hello(v: u32) -> HostToSidecar {
        HostToSidecar::HelloMsg(HelloMsg {
            t: "hello".into(),
            v: v.into(),
        })
    }
    pub fn auth_session(access_token: String, expires_at: i64, generation: u64) -> HostToSidecar {
        HostToSidecar::AuthSessionMsg(AuthSessionMsg {
            t: "auth_session".into(),
            access_token,
            expires_at,
            generation: generation as i64,
        })
    }
    pub fn open_session(session_id: String, cwd: String, title: Option<String>) -> HostToSidecar {
        HostToSidecar::OpenSessionMsg(OpenSessionMsg {
            t: "open_session".into(),
            session_id,
            cwd,
            title,
        })
    }
    pub fn close_session(session_id: String) -> HostToSidecar {
        HostToSidecar::CloseSessionMsg(CloseSessionMsg {
            t: "close_session".into(),
            session_id,
        })
    }
    pub fn focus_session(session_id: String) -> HostToSidecar {
        HostToSidecar::FocusSessionMsg(FocusSessionMsg {
            t: "focus_session".into(),
            session_id,
        })
    }
    pub fn set_practice(on: bool) -> HostToSidecar {
        HostToSidecar::SetPracticeMsg(SetPracticeMsg {
            t: "set_practice".into(),
            session_id: None,
            on,
        })
    }
    pub fn send_text(session_id: Option<String>, text: String) -> HostToSidecar {
        HostToSidecar::SendTextMsg(SendTextMsg {
            t: "send_text".into(),
            session_id,
            text,
        })
    }
    pub fn set_model_profile(profile: String) -> HostToSidecar {
        HostToSidecar::SetModelProfileMsg(SetModelProfileMsg {
            t: "set_model_profile".into(),
            session_id: None,
            profile: profile.parse().expect("validated model profile"),
        })
    }
    pub fn memory_search(query: String, kind: Option<String>) -> HostToSidecar {
        HostToSidecar::MemorySearchMsg(MemorySearchMsg {
            t: "memory_search".into(),
            query,
            kind,
        })
    }
    pub fn memory_get(id: String) -> HostToSidecar {
        HostToSidecar::MemoryGetMsg(MemoryGetMsg {
            t: "memory_get".into(),
            id,
        })
    }
    pub fn memory_list(
        filters: Option<serde_json::Value>,
        limit: Option<u32>,
        cursor: Option<String>,
    ) -> HostToSidecar {
        HostToSidecar::MemoryListMsg(MemoryListMsg {
            t: "memory_list".into(),
            filters: filters.map(super::record),
            limit: limit.map(i64::from),
            cursor,
        })
    }
    pub fn memory_create(node: serde_json::Value, edges: Vec<serde_json::Value>) -> HostToSidecar {
        HostToSidecar::MemoryCreateMsg(MemoryCreateMsg {
            t: "memory_create".into(),
            node: super::record(node),
            edges: edges.into_iter().map(super::record).collect(),
        })
    }
    pub fn memory_update(id: String, patch: serde_json::Value) -> HostToSidecar {
        HostToSidecar::MemoryUpdateMsg(MemoryUpdateMsg {
            t: "memory_update".into(),
            id,
            patch: super::record(patch),
        })
    }
    pub fn memory_delete(id: String) -> HostToSidecar {
        HostToSidecar::MemoryDeleteMsg(MemoryDeleteMsg {
            t: "memory_delete".into(),
            id,
        })
    }
    pub fn memory_pin(id: String, pinned: bool) -> HostToSidecar {
        HostToSidecar::MemoryPinMsg(MemoryPinMsg {
            t: "memory_pin".into(),
            id,
            pinned,
        })
    }
    pub fn memory_forget(id: String) -> HostToSidecar {
        HostToSidecar::MemoryForgetMsg(MemoryForgetMsg {
            t: "memory_forget".into(),
            id,
        })
    }
    pub fn permission(approved: bool) -> HostToSidecar {
        HostToSidecar::PermissionMsg(PermissionMsg {
            t: "permission".into(),
            session_id: None,
            approved,
        })
    }
}

impl HostToSidecar {
    /// Safe diagnostic label. Never log complete frames: auth and text variants
    /// may contain credentials or user content.
    pub fn safe_label(&self) -> &'static str {
        match self {
            Self::AuthSessionMsg(_) => "auth_session",
            Self::AuthClearedMsg(_) => "auth_cleared",
            Self::HelloMsg(_) => "hello",
            Self::ShutdownMsg(_) => "shutdown",
            _ => "command",
        }
    }
}

pub fn encode_host_msg(msg: &HostToSidecar) -> String {
    let mut line = serde_json::to_string(msg).expect("generated protocol message serializes");
    line.push('\n');
    line
}

pub fn decode_sidecar_line(line: &str) -> Result<SidecarToHost, serde_json::Error> {
    let value: serde_json::Value = serde_json::from_str(line)?;
    let tag = value.get("t").and_then(serde_json::Value::as_str);
    macro_rules! decode {
        ($message:ty, $variant:ident) => {
            serde_json::from_value::<$message>(value).map(SidecarToHost::$variant)
        };
    }
    match tag {
        Some("ready") => decode!(ReadyMsg, ReadyMsg),
        Some("snapshot") => decode!(SnapshotMsg, SnapshotMsg),
        Some("event") => decode!(EventMsg, EventMsg),
        Some("level") => decode!(LevelMsg, LevelMsg),
        Some("queue_state") => decode!(QueueStateMsg, QueueStateMsg),
        Some("fatal") => decode!(FatalMsg, FatalMsg),
        Some("auth_token_required") => decode!(AuthTokenRequiredMsg, AuthTokenRequiredMsg),
        _ => Err(serde_json::Error::io(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "unknown sidecar protocol message",
        ))),
    }
}

#[cfg(test)]
mod golden_tests {
    use super::*;
    use std::collections::BTreeSet;

    const GOLDENS: &str =
        include_str!("../../../../../packages/core/test/golden/sidecar-protocol.ndjson");

    #[test]
    fn generated_rust_types_round_trip_every_golden_frame() {
        let sidecar_tags = [
            "ready",
            "snapshot",
            "event",
            "level",
            "queue_state",
            "fatal",
            "auth_token_required",
        ];
        let mut tags = BTreeSet::new();
        for line in GOLDENS.lines().filter(|line| !line.is_empty()) {
            let expected: serde_json::Value = serde_json::from_str(line).unwrap();
            let tag = expected["t"].as_str().unwrap();
            tags.insert(tag.to_string());
            let actual = if sidecar_tags.contains(&tag) {
                serde_json::to_value(decode_sidecar_line(line).unwrap()).unwrap()
            } else {
                let message: HostToSidecar = serde_json::from_str(line).unwrap();
                serde_json::to_value(message).unwrap()
            };
            assert_eq!(actual, expected, "{tag}");
        }
        assert_eq!(tags.len(), 36);
    }

    #[test]
    fn generated_version_and_auth_diagnostics_are_safe() {
        let hello: serde_json::Value =
            serde_json::from_str(GOLDENS.lines().next().unwrap()).unwrap();
        assert_eq!(hello["v"].as_u64(), Some(PROTOCOL_VERSION as u64));
        let auth = host::auth_session("do-not-log".into(), 42, 1);
        assert_eq!(auth.safe_label(), "auth_session");
    }
}
