//! Internal component of the usage projection.

use super::*;

pub enum JsonlFileStatus {
    Complete,
    Partial,
    Limited,
}

pub struct JsonlFileParse {
    pub usage: FileUsage,
    pub status: JsonlFileStatus,
}

pub enum JsonlRecord {
    End,
    Record,
    Oversized,
    Limited,
}

/// Read exactly one JSONL record without ever allocating for an arbitrary
/// line. The source can contain large prompts or tool results, neither of
/// which is required to account for later numeric usage records.
pub fn read_bounded_jsonl_record(
    reader: &mut impl BufRead,
    record: &mut Vec<u8>,
    deadline: Instant,
) -> std::io::Result<JsonlRecord> {
    record.clear();
    let mut oversized = false;

    loop {
        if Instant::now() >= deadline {
            return Ok(JsonlRecord::Limited);
        }
        let (consumed, terminated, overflowed) = {
            let available = reader.fill_buf()?;
            if available.is_empty() {
                return Ok(if oversized {
                    JsonlRecord::Oversized
                } else if record.is_empty() {
                    JsonlRecord::End
                } else {
                    JsonlRecord::Record
                });
            }
            let newline = available.iter().position(|byte| *byte == b'\n');
            let consumed = newline.map_or(available.len(), |index| index + 1);
            let overflowed =
                oversized || record.len().saturating_add(consumed) > MAX_JSONL_RECORD_BYTES;
            if !overflowed {
                record.extend_from_slice(&available[..consumed]);
            }
            (consumed, newline.is_some(), overflowed)
        };
        reader.consume(consumed);
        if overflowed {
            oversized = true;
            record.clear();
        }
        if terminated {
            return Ok(if oversized {
                JsonlRecord::Oversized
            } else {
                JsonlRecord::Record
            });
        }
    }
}

pub fn parse_jsonl_usage(
    path: &Path,
    provider: JsonlProvider,
    cutoff_timestamp: i64,
    deadline: Instant,
    seen: &mut HashSet<String>,
) -> Option<JsonlFileParse> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file);
    let mut record = Vec::with_capacity(8 * 1024);
    let mut file_usage = FileUsage::default();
    let mut status = JsonlFileStatus::Complete;

    for _ in 0..MAX_RECORDS_PER_FILE {
        match read_bounded_jsonl_record(&mut reader, &mut record, deadline) {
            Ok(JsonlRecord::End) => {
                return Some(JsonlFileParse {
                    usage: file_usage,
                    status,
                });
            }
            Ok(JsonlRecord::Record) => {}
            Ok(JsonlRecord::Oversized) => {
                // A record too large to read cannot be inspected, so only
                // downgrade completeness when this provider can carry usage
                // inside such a record. Otherwise the skipped record is known
                // non-numeric content and every usage total stays complete.
                if provider.usage_can_be_oversized() {
                    status = JsonlFileStatus::Partial;
                }
                continue;
            }
            Ok(JsonlRecord::Limited) => {
                return Some(JsonlFileParse {
                    usage: file_usage,
                    status: JsonlFileStatus::Limited,
                });
            }
            Err(_) => {
                return Some(JsonlFileParse {
                    usage: file_usage,
                    status: JsonlFileStatus::Partial,
                });
            }
        }
        let Ok(record) = serde_json::from_slice::<JsonlRecordProjection>(&record) else {
            status = JsonlFileStatus::Partial;
            continue;
        };
        if record.record_type.invalid {
            status = JsonlFileStatus::Partial;
            continue;
        }
        let record_complete = match provider {
            JsonlProvider::Codex => {
                parse_codex_record(&record, &mut file_usage, cutoff_timestamp, seen)
            }
            JsonlProvider::ClaudeCode => {
                parse_claude_record(&record, &mut file_usage, cutoff_timestamp, seen)
            }
            JsonlProvider::Pi => parse_pi_record(&record, &mut file_usage, cutoff_timestamp, seen),
            JsonlProvider::CommandCode => {
                parse_command_code_record(&record, &mut file_usage, cutoff_timestamp, seen)
            }
        };
        if !record_complete {
            status = JsonlFileStatus::Partial;
        }
    }
    Some(JsonlFileParse {
        usage: file_usage,
        status: JsonlFileStatus::Limited,
    })
}
