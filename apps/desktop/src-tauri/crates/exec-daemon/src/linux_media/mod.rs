//! Portable Linux/CLI media engine (`execd media <subcommand>`).
//!
//! Executes discrete `ffprobe`, `ffmpeg`, and pipe-driven headless Chromium
//! commands with bounded process lifetimes and zero shell interpolation.

pub mod cdp_pipe;
pub mod chromium_capture;
pub mod export;
pub mod ffmpeg;
pub mod ffprobe;
pub mod peaks;
pub mod runner;

#[cfg(test)]
mod tests;

use std::collections::BTreeMap;

use serde_json::{json, Value};

pub use runner::{
    resolve_bin, run_bounded, terminate_process_group, validate_path_arg, CommandOutput, MediaError,
};

fn parse_cli(args: &[String]) -> Result<(&str, BTreeMap<String, String>), MediaError> {
    let mut slice = args;
    if slice
        .first()
        .is_some_and(|s| s.ends_with("execd") || s.ends_with("exec-media"))
    {
        slice = &slice[1..];
    }
    if slice.first().map(String::as_str) == Some("media") {
        slice = &slice[1..];
    }
    let Some((subcmd, rest)) = slice.split_first() else {
        return Err(MediaError::invalid("Missing media subcommand."));
    };
    let mut flags = BTreeMap::new();
    for pair in rest.chunks(2) {
        let key = pair[0]
            .strip_prefix("--")
            .ok_or_else(|| MediaError::invalid("Expected --flag options."))?;
        let val = pair
            .get(1)
            .ok_or_else(|| MediaError::invalid(format!("Missing value for --{key}.")))?;
        flags.insert(key.to_owned(), val.clone());
    }
    Ok((subcmd.as_str(), flags))
}

fn execute_subcommand(subcmd: &str, flags: &BTreeMap<String, String>) -> Result<Value, MediaError> {
    let req = |k: &str| {
        flags
            .get(k)
            .map(String::as_str)
            .ok_or_else(|| MediaError::invalid(format!("Missing --{k}.")))
    };
    let num = |k: &str, def: u64| match flags.get(k) {
        Some(v) => v
            .parse::<u64>()
            .map_err(|_| MediaError::invalid(format!("Invalid --{k}."))),
        None => Ok(def),
    };
    let path = |k: &str| validate_path_arg(req(k)?, k);
    match subcmd {
        "probe" => ffprobe::probe_file(path("input")?),
        "proxy" => ffmpeg::transcode_proxy(path("input")?, path("output")?),
        "poster" => ffmpeg::extract_poster(path("input")?, path("output")?, num("time-ms", 0)?),
        "frame" => ffmpeg::extract_frame(path("input")?, path("output")?, num("time-ms", 0)?),
        "peaks" => peaks::generate_peaks(path("input")?, path("output")?),
        "sprites" => ffmpeg::generate_sprites(
            path("input")?,
            path("output-dir")?,
            num("interval-ms", 2000)?,
        ),
        "check" => chromium_capture::run_check(
            path("html")?,
            num("width", 1280)? as u32,
            num("height", 720)? as u32,
            num("fps", 30)? as u32,
        ),
        "capture" => chromium_capture::run_capture(
            path("html")?,
            path("output-dir")?,
            num("fps", 30)? as u32,
            num("frames", 1)? as u32,
            num("width", 1280)? as u32,
            num("height", 720)? as u32,
        ),
        "export" => export::run_export(path("plan")?, path("output")?, |line| println!("{line}")),
        _ => Err(MediaError::invalid(format!(
            "Unsupported media subcommand '{subcmd}'."
        ))),
    }
}

pub fn run_cli(args: &[String]) -> i32 {
    let outcome = parse_cli(args).and_then(|(subcmd, flags)| {
        let res = execute_subcommand(subcmd, &flags);
        if let Some(result_path) = flags.get("result") {
            let body = res
                .clone()
                .unwrap_or_else(|e| json!({ "ok": false, "code": e.code, "message": e.message }));
            if let Ok(bytes) = serde_json::to_vec(&body) {
                let _ = std::fs::write(result_path, bytes);
            }
        }
        res
    });
    match outcome {
        Ok(val) => {
            println!("{val}");
            0
        }
        Err(err) => {
            println!(
                "{}",
                json!({ "ok": false, "code": err.code, "message": err.message })
            );
            1
        }
    }
}
