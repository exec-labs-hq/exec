//! Internal component of the usage projection for Antigravity CLI.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::path::Path;
use std::time::Instant;

use super::super::providers::antigravity::{db_path, validated_session_id};
use super::antigravity_metadata::load_conversation_metadata;
use super::antigravity_records::{
    first_non_whitespace, parse_iso, parse_token_count_record, TaskLogRecord,
};
use super::*;

const MAX_TASK_LOG_BYTES: u64 = 64 * 1024 * 1024;

pub fn scan_antigravity(home: &Path, cutoff_timestamp: i64) -> ProviderScan {
    let mut scan = ProviderScan::default();
    let root = home.join(".gemini/antigravity-cli");
    match fs::metadata(&root) {
        Ok(m) if m.is_dir() => {}
        Ok(_) => {
            scan.status = UsageSourceStatus::Partial;
            return scan;
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            scan.status = UsageSourceStatus::Absent;
            return scan;
        }
        Err(_) => {
            scan.status = UsageSourceStatus::Unavailable;
            return scan;
        }
    }

    let deadline = Instant::now() + PROVIDER_DEADLINE;
    scan.status = UsageSourceStatus::Available;
    let metadata_scan = load_conversation_metadata(&db_path(home), deadline);
    let mut incomplete = matches!(
        metadata_scan.status,
        UsageSourceStatus::Partial | UsageSourceStatus::Unavailable
    );
    let mut limited = metadata_scan.status == UsageSourceStatus::Limited;
    let brain_dir = root.join("brain");
    let brain_entries = match fs::read_dir(&brain_dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            if incomplete {
                scan.status = UsageSourceStatus::Partial;
            } else if limited {
                scan.status = UsageSourceStatus::Limited;
            }
            return scan;
        }
        Err(_) => {
            scan.status = UsageSourceStatus::Partial;
            return scan;
        }
    };

    let mut sessions: HashMap<String, FileUsage> = HashMap::new();
    let mut next_source_key = 0u64;
    let mut candidates = 0usize;

    for conv_entry in brain_entries {
        if Instant::now() >= deadline || candidates >= MAX_FILES_PER_PROVIDER {
            limited = true;
            break;
        }
        let Ok(conv_entry) = conv_entry else {
            incomplete = true;
            continue;
        };
        let Some(name) = conv_entry.file_name().to_str().map(str::to_string) else {
            incomplete = true;
            continue;
        };
        let Some(conv_id) = validated_session_id(&name) else {
            continue;
        };
        let is_directory = match conv_entry.file_type() {
            Ok(file_type) => file_type.is_dir(),
            Err(_) => {
                incomplete = true;
                continue;
            }
        };
        if !is_directory {
            continue;
        }

        let tasks_dir = conv_entry.path().join(".system_generated").join("tasks");
        let task_entries = match fs::read_dir(&tasks_dir) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => {
                incomplete = true;
                continue;
            }
        };

        let meta = metadata_scan.conversations.get(conv_id);
        let conv_directory = meta.and_then(|m| m.directory.clone());
        let conv_updated_at = meta.and_then(|m| m.updated_at);

        for task_entry in task_entries {
            if Instant::now() >= deadline || candidates >= MAX_FILES_PER_PROVIDER {
                limited = true;
                break;
            }
            let Ok(task_entry) = task_entry else {
                incomplete = true;
                continue;
            };
            let task_name = task_entry.file_name();
            if !task_name
                .to_str()
                .is_some_and(|name| name.starts_with("task-") && name.ends_with(".log"))
            {
                continue;
            }
            let is_file = match task_entry.file_type() {
                Ok(file_type) => file_type.is_file(),
                Err(_) => {
                    incomplete = true;
                    continue;
                }
            };
            if !is_file {
                continue;
            }

            candidates += 1;
            let task_path = task_entry.path();
            let metadata = match fs::metadata(&task_path) {
                Ok(m) => m,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(_) => {
                    incomplete = true;
                    continue;
                }
            };
            if metadata.len() == 0 {
                continue;
            }
            if metadata.len() > MAX_TASK_LOG_BYTES {
                limited = true;
                continue;
            }

            let file_mtime = metadata.modified().ok().and_then(|modified| {
                let ts = chrono::DateTime::<chrono::Utc>::from(modified).timestamp();
                has_usable_usage_timestamp(ts).then_some(ts)
            });
            if let Some(mtime) = file_mtime {
                if mtime < cutoff_timestamp {
                    let file_usage = sessions.entry(conv_id.to_string()).or_insert_with(|| {
                        next_source_key = next_source_key.saturating_add(1);
                        FileUsage {
                            source_key: next_source_key,
                            recorded_cwd: conv_directory.clone(),
                            ..FileUsage::default()
                        }
                    });
                    file_usage.has_out_of_window_history = true;
                    continue;
                }
            }

            let Ok(file) = File::open(&task_path) else {
                incomplete = true;
                continue;
            };
            let mut reader = BufReader::new(file.take(MAX_TASK_LOG_BYTES));
            match first_non_whitespace(&mut reader, deadline) {
                Ok(Some(b'{')) => {}
                Ok(Some(_)) | Ok(None) => {
                    incomplete = true;
                    continue;
                }
                Err(error) if error.kind() == std::io::ErrorKind::TimedOut => {
                    limited = true;
                    break;
                }
                Err(_) => {
                    incomplete = true;
                    continue;
                }
            }

            let deserializer =
                serde_json::Deserializer::from_reader(reader).into_iter::<TaskLogRecord>();
            let mut records_in_file = 0usize;

            for record_res in deserializer {
                if Instant::now() >= deadline || records_in_file >= MAX_RECORDS_PER_FILE {
                    limited = true;
                    break;
                }
                let Ok(record) = record_res else {
                    incomplete = true;
                    break;
                };
                if record.record_type.invalid {
                    incomplete = true;
                    continue;
                }
                if record.record_type.value.as_deref() != Some("token_count") {
                    continue;
                }
                records_in_file += 1;

                let Some(parsed) = parse_token_count_record(&record) else {
                    incomplete = true;
                    continue;
                };
                let event_timestamp = record
                    .timestamp
                    .value
                    .as_deref()
                    .and_then(parse_iso)
                    .or_else(|| {
                        record
                            .info
                            .as_ref()
                            .and_then(|i| i.timestamp.value.as_deref())
                            .and_then(parse_iso)
                    })
                    .or(file_mtime)
                    .or(conv_updated_at);
                let Some(event_timestamp) = event_timestamp else {
                    incomplete = true;
                    continue;
                };

                let file_usage = sessions.entry(conv_id.to_string()).or_insert_with(|| {
                    next_source_key = next_source_key.saturating_add(1);
                    FileUsage {
                        source_key: next_source_key,
                        recorded_cwd: conv_directory.clone(),
                        ..FileUsage::default()
                    }
                });

                let model = record
                    .info
                    .as_ref()
                    .and_then(|i| i.model.value.as_deref())
                    .or(record.model.value.as_deref());
                record_model(file_usage, model);
                file_usage.record(event_timestamp, cutoff_timestamp, parsed);
            }
        }
    }

    if scan.status == UsageSourceStatus::Available {
        scan.status = if limited {
            UsageSourceStatus::Limited
        } else if incomplete {
            UsageSourceStatus::Partial
        } else {
            UsageSourceStatus::Available
        };
    }
    scan.records_read = sessions.values().map(FileUsage::observed_events).sum();
    scan.files = sessions.into_values().collect();
    scan
}
