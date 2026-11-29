//! Filtergraph builder and `ebur128` loudness measurement for `linux_media::export`.

use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};

use super::ExportPlan;
use crate::linux_media::run_bounded;

pub(super) fn build_filtergraph(plan: &ExportPlan) -> String {
    let mut parts = Vec::new();
    let mut current_v = "[0:v]".to_owned();
    let mut audio_inputs = vec!["[1:a]".to_owned()];

    for (idx, clip) in plan.clips.iter().enumerate() {
        let input_idx = idx + 2;
        let trim_s = (clip.trim_start_ms as f64) / 1000.0;
        let dur_s = (clip.duration_ms.max(40) as f64) / 1000.0;
        let start_s = (clip.start_ms as f64) / 1000.0;
        let end_s = start_s + dur_s;

        if matches!(clip.kind.as_str(), "video" | "image" | "overlay" | "motion") {
            let (v_clip, v_next) = (format!("[vc{idx}]"), format!("[vo{idx}]"));
            parts.push(format!(
                "[{input_idx}:v]trim=start={trim_s:.3}:duration={dur_s:.3},setpts=PTS-STARTPTS+{start_s:.3}/TB,scale={}:{}:force_original_aspect_ratio=decrease,pad={}:{}:(ow-iw)/2:(oh-ih)/2{v_clip}",
                plan.width, plan.height, plan.width, plan.height
            ));
            parts.push(format!(
                "{current_v}{v_clip}overlay=eof_action=pass:enable='between(t,{start_s:.3},{end_s:.3})'{v_next}"
            ));
            current_v = v_next;
        }
        let include_audio = clip.has_audio.unwrap_or(matches!(
            clip.kind.as_str(),
            "audio" | "music" | "voice" | "sfx"
        ));
        if include_audio {
            let a_clip = format!("[ac{idx}]");
            let gain = clip.gain_db.clamp(-60.0, 12.0);
            let delay_ms = clip.start_ms;
            parts.push(format!(
                "[{input_idx}:a]atrim=start={trim_s:.3}:duration={dur_s:.3},asetpts=PTS-STARTPTS,volume={gain:.2}dB,adelay={delay_ms}|{delay_ms}{a_clip}"
            ));
            audio_inputs.push(a_clip);
        }
    }

    parts.push(format!("{current_v}null[vout]"));
    if audio_inputs.len() == 1 {
        parts.push(format!("{}anull[aout]", audio_inputs[0]));
    } else {
        parts.push(format!(
            "{}amix=inputs={}:duration=first:normalize=0[aout]",
            audio_inputs.join(""),
            audio_inputs.len()
        ));
    }
    parts.join(";")
}

pub(super) fn measure_loudness(ffmpeg_bin: &Path, mp4_path: &Path) -> Value {
    let mp4 = mp4_path.to_string_lossy();
    let args: Vec<String> = [
        "-nostdin",
        "-i",
        mp4.as_ref(),
        "-af",
        "ebur128=peak=true",
        "-f",
        "null",
        "-",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect();
    run_bounded(ffmpeg_bin, &args, Duration::from_secs(60), 64 * 1024)
        .map(|out| parse_ebur128_stderr(&out.stderr))
        .unwrap_or_else(|_| json!({ "integratedLufs": -70.0, "truePeakDb": -70.0 }))
}

pub fn parse_ebur128_stderr(stderr: &str) -> Value {
    let (mut integrated, mut peak) = (-70.0_f64, -70.0_f64);
    for line in stderr.lines().map(str::trim) {
        if let Some(val) = line
            .strip_prefix("I:")
            .and_then(|r| r.split_whitespace().next())
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|v| v.is_finite())
        {
            integrated = val;
        } else if let Some(val) = line
            .strip_prefix("Peak:")
            .and_then(|r| r.split_whitespace().next())
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|v| v.is_finite())
        {
            peak = val;
        }
    }
    json!({ "integratedLufs": integrated, "truePeakDb": peak })
}
