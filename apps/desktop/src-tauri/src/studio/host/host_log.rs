//! Forwards the Studio host's own log lines into the app log.
//!
//! The host's stderr also carries the vendored engine's console output, which
//! can include provider text, so stderr is never logged wholesale. Only a line
//! the host wrote through its logger - marked with `PREFIX` and shaped as
//! `{level, component, message}` - is forwarded, after validation and bounding.

use serde::Deserialize;

const PREFIX: &[u8] = b"EXEC_LOG ";
const MAX_LINE_BYTES: usize = 1024;
const MAX_FIELD_BYTES: usize = 200;

#[derive(Debug, PartialEq, Eq)]
pub(super) enum HostLogLevel {
    Warn,
    Error,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Raw {
    level: String,
    component: String,
    message: String,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct HostLog {
    pub level: HostLogLevel,
    pub component: String,
    pub message: String,
}

/// Returns the log carried by one stderr line, or `None` for anything else.
pub(super) fn parse(line: &[u8]) -> Option<HostLog> {
    let json = line.strip_prefix(PREFIX)?;
    let raw: Raw = serde_json::from_slice(json).ok()?;
    let level = match raw.level.as_str() {
        "warn" => HostLogLevel::Warn,
        "error" => HostLogLevel::Error,
        _ => return None,
    };
    let bounded = |value: &str| !value.is_empty() && value.len() <= MAX_FIELD_BYTES;
    (bounded(&raw.component) && bounded(&raw.message)).then_some(HostLog {
        level,
        component: raw.component,
        message: raw.message,
    })
}

pub(super) fn emit(log: &HostLog) {
    match log.level {
        HostLogLevel::Warn => {
            tracing::warn!(target: "studio-host", component = %log.component, "{}", log.message)
        }
        HostLogLevel::Error => {
            tracing::error!(target: "studio-host", component = %log.component, "{}", log.message)
        }
    }
}

/// Splits a byte stream into lines in fixed memory. A line longer than
/// `MAX_LINE_BYTES` is dropped whole, never truncated into something parseable.
#[derive(Default)]
pub(super) struct LineSplitter {
    line: Vec<u8>,
    overflowed: bool,
}

impl LineSplitter {
    pub(super) fn feed(&mut self, chunk: &[u8], mut on_line: impl FnMut(&[u8])) {
        for &byte in chunk {
            if byte == b'\n' {
                if !self.overflowed {
                    on_line(&self.line);
                }
                self.line.clear();
                self.overflowed = false;
            } else if self.line.len() < MAX_LINE_BYTES {
                self.line.push(byte);
            } else {
                self.overflowed = true;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forwards_only_marked_well_formed_lines() {
        let line = br#"EXEC_LOG {"level":"warn","component":"canvas","message":"preview could not refresh"}"#;
        assert_eq!(
            parse(line),
            Some(HostLog {
                level: HostLogLevel::Warn,
                component: "canvas".into(),
                message: "preview could not refresh".into()
            })
        );
        assert_eq!(parse(b"provider said: secret prompt text"), None);
    }

    #[test]
    fn rejects_unknown_fields_levels_and_oversized_values() {
        assert_eq!(
            parse(br#"EXEC_LOG {"level":"warn","component":"a","message":"m","extra":"x"}"#),
            None
        );
        assert_eq!(
            parse(br#"EXEC_LOG {"level":"info","component":"a","message":"m"}"#),
            None
        );
        let long = format!(
            r#"EXEC_LOG {{"level":"warn","component":"a","message":"{}"}}"#,
            "m".repeat(300)
        );
        assert_eq!(parse(long.as_bytes()), None);
        assert_eq!(parse(b"EXEC_LOG not json"), None);
    }

    #[test]
    fn splitter_handles_chunk_boundaries_and_drops_oversized_lines_whole() {
        let mut splitter = LineSplitter::default();
        let mut lines: Vec<Vec<u8>> = Vec::new();
        splitter.feed(b"ab", |l| lines.push(l.to_vec()));
        splitter.feed(b"c\nd", |l| lines.push(l.to_vec()));
        splitter.feed(b"\n", |l| lines.push(l.to_vec()));
        assert_eq!(lines, vec![b"abc".to_vec(), b"d".to_vec()]);

        lines.clear();
        let mut oversized = vec![b'x'; MAX_LINE_BYTES + 10];
        oversized.extend_from_slice(b"\nok\n");
        splitter.feed(&oversized, |l| lines.push(l.to_vec()));
        assert_eq!(lines, vec![b"ok".to_vec()]);
    }

    #[test]
    fn emit_formats_studio_host_subcomponent() {
        let log = HostLog {
            level: HostLogLevel::Warn,
            component: "canvas".into(),
            message: "preview could not refresh".into(),
        };
        let lines = exec_runtime_logging::capture_json_lines("app", || emit(&log));
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0]["component"], "studio-host/canvas");
        assert_eq!(lines[0]["msg"], "preview could not refresh");
        assert_eq!(lines[0]["level"], "WARN");
    }
}
