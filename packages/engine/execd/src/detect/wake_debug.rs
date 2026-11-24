//! Opt-in evidence for "it did not wake": saves the audio the wake model really heard.
//!
//! Why: a missed wake leaves no trace (the score is near 0, nothing fires), and test clips cannot
//! reproduce a real person on a real microphone. Set `EXEC_WAKE_DEBUG_DIR` and every stretch of
//! speech-like sound is saved as a short WAV named with the best score the model gave it, so a miss
//! can be replayed, scored offline and trained on. Off unless the variable is set. Audio stays on
//! this machine, in that folder; at most `KEEP` files are kept.
//! How it fits: `WakeSpotter::push` calls [`WakeDebug::observe`] once per scored 80 ms piece.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

/// Seconds of audio kept before a stretch is saved: enough for the lead-in the model needs.
const KEEP_SAMPLES: usize = 16_000 * 4;
/// Piece loudness (RMS, 16-bit scale) that starts a stretch: quiet speech, not room noise.
const LOUD: f32 = 300.0;
/// Pieces of quiet after the last loud one before the stretch is saved (1 s).
const TAIL_CHUNKS: u32 = 12;
/// Files kept; older ones are deleted.
const KEEP_FILES: usize = 60;

pub(super) struct WakeDebug {
    dir: PathBuf,
    ring: VecDeque<i16>,
    quiet: u32,
    open: bool,
    peak: f32,
    woke: bool,
}

impl WakeDebug {
    /// `Some` only when `EXEC_WAKE_DEBUG_DIR` names a folder that can be created.
    pub(super) fn from_env() -> Option<Self> {
        let dir = PathBuf::from(std::env::var_os("EXEC_WAKE_DEBUG_DIR")?);
        std::fs::create_dir_all(&dir).ok()?;
        Some(Self {
            dir,
            ring: VecDeque::with_capacity(KEEP_SAMPLES + 1280),
            quiet: 0,
            open: false,
            peak: 0.0,
            woke: false,
        })
    }

    /// One scored piece. `score` is `None` while the model warms up; `woke` marks the confirmed piece.
    pub(super) fn observe(&mut self, chunk: &[i16], score: Option<f32>, woke: bool) {
        self.ring.extend(chunk);
        while self.ring.len() > KEEP_SAMPLES {
            self.ring.pop_front();
        }
        let rms = (chunk.iter().map(|&s| f32::from(s).powi(2)).sum::<f32>()
            / chunk.len().max(1) as f32)
            .sqrt();
        let s = score.unwrap_or(0.0);
        if rms >= LOUD || s >= 0.3 {
            self.open = true;
            self.quiet = 0;
        } else if self.open {
            self.quiet += 1;
        }
        self.peak = self.peak.max(s);
        self.woke |= woke;
        if self.open && self.quiet >= TAIL_CHUNKS {
            self.save();
        }
    }

    fn save(&mut self) {
        let ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_millis());
        let verdict = if self.woke { "woke" } else { "silent" };
        let name = format!("{ms}_peak{:03.0}_{verdict}.wav", self.peak * 100.0);
        let pcm: Vec<i16> = self.ring.iter().copied().collect();
        write_private(&self.dir.join(name), &wav(&pcm));
        self.open = false;
        self.quiet = 0;
        self.peak = 0.0;
        self.woke = false;
        self.prune();
    }

    fn prune(&self) {
        let Ok(read) = std::fs::read_dir(&self.dir) else {
            return;
        };
        let mut files: Vec<_> = read
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|x| x == "wav"))
            .collect();
        files.sort();
        for old in files.iter().take(files.len().saturating_sub(KEEP_FILES)) {
            let _ = std::fs::remove_file(old);
        }
    }
}

/// Write owner-only (0600) through a temp file, so a reader never sees half a recording.
fn write_private(path: &std::path::Path, bytes: &[u8]) {
    use std::io::Write;
    let temp = path.with_extension("tmp");
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
    let wrote = opts
        .open(&temp)
        .and_then(|mut f| f.write_all(bytes))
        .is_ok();
    if !wrote || std::fs::rename(&temp, path).is_err() {
        let _ = std::fs::remove_file(&temp);
    }
}

/// 16 kHz mono 16-bit WAV.
fn wav(pcm: &[i16]) -> Vec<u8> {
    let data = (pcm.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + pcm.len() * 2);
    out.extend(b"RIFF");
    out.extend((36 + data).to_le_bytes());
    out.extend(b"WAVEfmt ");
    out.extend(16u32.to_le_bytes());
    out.extend(1u16.to_le_bytes());
    out.extend(1u16.to_le_bytes());
    out.extend(16_000u32.to_le_bytes());
    out.extend(32_000u32.to_le_bytes());
    out.extend(2u16.to_le_bytes());
    out.extend(16u16.to_le_bytes());
    out.extend(b"data");
    out.extend(data.to_le_bytes());
    out.extend(pcm.iter().flat_map(|s| s.to_le_bytes()));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn debug_in(dir: &std::path::Path) -> WakeDebug {
        WakeDebug {
            dir: dir.to_path_buf(),
            ring: VecDeque::new(),
            quiet: 0,
            open: false,
            peak: 0.0,
            woke: false,
        }
    }

    #[test]
    fn a_stretch_of_speech_is_saved_with_its_score_once_it_ends() {
        let dir = std::env::temp_dir().join(format!("wake-debug-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut d = debug_in(&dir);
        let loud = vec![2000i16; 1280];
        let quiet = vec![0i16; 1280];
        d.observe(&quiet, Some(0.0), false);
        d.observe(&loud, Some(0.42), false);
        for _ in 0..TAIL_CHUNKS {
            d.observe(&quiet, Some(0.0), false);
        }
        let names: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into())
            .collect();
        assert_eq!(names.len(), 1);
        assert!(names[0].contains("peak042_silent"), "{names:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn saved_audio_is_readable_only_by_its_owner() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("wake-debug-mode-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.wav");
        write_private(&file, &wav(&[1, 2]));
        assert_eq!(
            std::fs::metadata(&file).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert!(!dir.join("a.tmp").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn room_noise_saves_nothing() {
        let dir = std::env::temp_dir().join(format!("wake-debug-quiet-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut d = debug_in(&dir);
        for _ in 0..50 {
            d.observe(&vec![20i16; 1280], Some(0.0), false);
        }
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_wav_header_is_valid() {
        let w = wav(&[1, 2, 3]);
        assert_eq!(&w[..4], b"RIFF");
        assert_eq!(w.len(), 44 + 6);
    }
}
