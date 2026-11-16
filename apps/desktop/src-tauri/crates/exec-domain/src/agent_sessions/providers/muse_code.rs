//! Muse Code sessions.
//!
//! Muse Code stores session transcripts under `~/.local/share/muse/sessions/YYYY/MM/<id>/session.jsonl`
//! (or `$XDG_DATA_HOME/muse/sessions`). Each record is a JSON envelope with `record_type: "event"`,
//! `payload_type`, `payload`, `recorded_at`, and `stream: { kind: "session", id }`.

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::{
    is_authored_prompt, is_jsonl_transcript, path_field, string_field, text_parts, AgentExperience,
    ResumeContract, SessionHeader, SessionSourceAdapter,
};

pub struct MuseCodeSource;

impl SessionSourceAdapter for MuseCodeSource {
    fn provider_id(&self) -> &'static str {
        "muse_code"
    }

    fn display_name(&self) -> &'static str {
        "Muse Code"
    }

    fn experience(&self) -> AgentExperience {
        AgentExperience::Managed
    }

    fn roots(&self, home: &Path) -> Vec<PathBuf> {
        let default_root = home.join(".local/share/muse/sessions");
        if let Some(xdg) = std::env::var_os("XDG_DATA_HOME") {
            let xdg_path = PathBuf::from(xdg);
            if xdg_path.is_absolute() {
                let custom = xdg_path.join("muse/sessions");
                if custom != default_root {
                    return vec![custom, default_root];
                }
            }
        }
        vec![default_root]
    }

    fn is_candidate(&self, file_name: &str) -> bool {
        is_jsonl_transcript(file_name)
    }

    fn absorb(&self, record: &Value, header: &mut SessionHeader) {
        if header.provider_session_id.is_none() {
            header.provider_session_id = record
                .get("stream")
                .and_then(|stream| string_field(stream, "id"));
        }
        if header.recorded_cwd.is_none()
            && string_field(record, "payload_type").as_deref() == Some("runtime.session.metadata")
        {
            header.recorded_cwd = record
                .get("payload")
                .and_then(|p| p.get("record"))
                .and_then(|r| path_field(r, "workspace_root"));
        }
        if header.created_at.is_none() {
            if let Some(micros) = record.get("recorded_at").and_then(Value::as_i64) {
                header.created_at = Some(if micros > 1_000_000_000_000_000 {
                    micros / 1_000_000
                } else if micros > 1_000_000_000_000 {
                    micros / 1_000
                } else {
                    micros
                });
            }
        }
    }

    fn first_prompt(&self, record: &Value) -> Option<String> {
        let payload = record.get("payload")?;
        let candidate: String = match string_field(record, "payload_type")?.as_str() {
            "runtime.user_intent.accepted" => {
                if let Some(surface) = string_field(payload, "surface") {
                    if surface != "main" {
                        return None;
                    }
                }
                text_parts(payload.get("refill_blocks")?)
                    .into_iter()
                    .map(str::trim)
                    .find(|text| !text.is_empty())?
                    .to_string()
            }
            "runtime.command_intake.received" => {
                let command = payload.get("record")?.get("command")?;
                if string_field(command, "kind").as_deref() != Some("turn_submit") {
                    return None;
                }
                string_field(command, "prompt")?
            }
            "conversation.user_message" => string_field(payload, "text")?,
            _ => return None,
        };
        let trimmed = candidate.trim();
        is_authored_prompt(trimmed).then(|| trimmed.to_string())
    }

    fn resume(&self) -> ResumeContract {
        ResumeContract::ManagedAdapter
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_first_prompt_from_real_muse_user_intent_and_skips_injected_preamble() {
        let parse = |row: &str| serde_json::from_str::<Value>(row).expect("fixture parses");

        let tui_prompt = parse(
            r#"{"record_type":"event","payload_type":"runtime.user_intent.accepted","payload":{"surface":"main","semantic_kind":{"kind":"chat"},"refill_blocks":[{"kind":"text","text":"What's up bro?"}]}}"#,
        );
        assert_eq!(
            MuseCodeSource.first_prompt(&tui_prompt).as_deref(),
            Some("What's up bro?")
        );

        let acp_steered_prompt = parse(
            r###"{"record_type":"event","payload_type":"runtime.user_intent.accepted","payload":{"surface":"main","semantic_kind":{"kind":"chat"},"refill_blocks":[{"kind":"text","text":"## Exec built-in browser\n\nYou are running inside Exec.\n\nVerify the latest model released by the company Alibaba."}]}}"###,
        );
        assert_eq!(
            MuseCodeSource.first_prompt(&acp_steered_prompt).as_deref(),
            None
        );
    }
}
