//! The wake phrase model: openWakeWord's three small ONNX networks run in a row.
//!
//! What: audio -> mel spectrogram -> speech embedding -> phrase classifier, one 80 ms piece at a
//! time, following openWakeWord's streaming pipeline (shared mel and embedding models, plus one
//! small classifier trained for the phrase).
//! Why: the first two stages are phrase-independent, so a new phrase only needs a new classifier.
//! Files in the model directory: `melspectrogram.onnx`, `embedding_model.onnx`, `hey_exec.onnx`.
//!
//! Plain English: the first network turns sound into a picture of its frequencies over time, the
//! second turns the last ~0.8 s of that picture into 96 numbers describing what was said, and the
//! third looks at the last 16 such descriptions and answers "is that Hey Exec?".

use std::collections::VecDeque;
use std::path::Path;

use ort::session::Session;
use ort::value::Tensor;

use super::wake::{WakeScorer, CHUNK_SAMPLES};

/// Directory entries, fixed so provisioning and the engine agree without extra config keys.
pub const MEL_FILE: &str = "melspectrogram.onnx";
pub const EMBEDDING_FILE: &str = "embedding_model.onnx";
pub const PHRASE_FILE: &str = "hey_exec.onnx";

/// Mel bands per frame, and frames the embedding network looks at (~0.8 s).
const MEL_BANDS: usize = 32;
const EMBED_FRAMES: usize = 76;
/// Numbers per embedding, and embeddings the classifier looks at.
const EMBED_DIM: usize = 96;
const CLASSIFIER_WINDOW: usize = 16;
/// The mel network needs a little audio before each piece to fill its first window.
const MEL_CONTEXT: usize = 160 * 3;

/// One small network on one thread, held to the least memory it can run in. The wake models are
/// always listening, so unlike a call-time model they are tuned for footprint: no arena that keeps
/// its peak allocation, no planned-memory reuse cache, and no spinning threads burning idle CPU.
fn lean_session(path: &Path, what: &str) -> Result<Session, String> {
    use ort::ep::CPU;
    let build = || -> Result<Session, ort::Error> {
        Session::builder()?
            .with_intra_threads(1)?
            .with_inter_threads(1)?
            .with_intra_op_spinning(false)?
            .with_memory_pattern(false)?
            .with_execution_providers([CPU::default().with_arena_allocator(false).build()])?
            .commit_from_file(path)
    };
    build().map_err(|e| format!("load {what} model {}: {e}", path.display()))
}

pub(super) struct OnnxWakeScorer {
    mel: Session,
    embedding: Session,
    classifier: Session,
    /// Newest samples, as the mel network wants them (raw int16 values, not scaled).
    audio: VecDeque<f32>,
    mel_frames: VecDeque<[f32; MEL_BANDS]>,
    embeddings: VecDeque<[f32; EMBED_DIM]>,
}

impl OnnxWakeScorer {
    pub(super) fn load(dir: &str) -> Result<Self, String> {
        let open = |file: &str, what: &str| lean_session(&Path::new(dir).join(file), what);
        Ok(Self {
            mel: open(MEL_FILE, "wake mel")?,
            embedding: open(EMBEDDING_FILE, "wake embedding")?,
            classifier: open(PHRASE_FILE, "wake phrase")?,
            audio: VecDeque::with_capacity(CHUNK_SAMPLES + MEL_CONTEXT),
            mel_frames: VecDeque::with_capacity(EMBED_FRAMES + 1),
            embeddings: VecDeque::with_capacity(CLASSIFIER_WINDOW + 1),
        })
    }

    fn run(
        session: &mut Session,
        shape: &[usize],
        data: Vec<f32>,
        what: &str,
    ) -> Result<Vec<f32>, String> {
        let input =
            Tensor::from_array((shape.to_vec(), data)).map_err(|e| format!("{what} input: {e}"))?;
        let outputs = session
            .run(ort::inputs![input])
            .map_err(|e| format!("{what} inference: {e}"))?;
        let (_, out) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("{what} output: {e}"))?;
        Ok(out.to_vec())
    }
}

impl WakeScorer for OnnxWakeScorer {
    fn score(&mut self, chunk: &[i16]) -> Result<Option<f32>, String> {
        self.audio.extend(chunk.iter().map(|s| f32::from(*s)));
        while self.audio.len() > CHUNK_SAMPLES + MEL_CONTEXT {
            self.audio.pop_front();
        }
        let samples: Vec<f32> = self.audio.iter().copied().collect();
        let mel = Self::run(&mut self.mel, &[1, samples.len()], samples, "wake mel")?;
        let (frames, rest) = mel.as_chunks::<MEL_BANDS>();
        if !rest.is_empty() {
            return Err("wake mel returned an unexpected shape".into());
        }
        for frame in frames {
            let mut scaled = [0.0f32; MEL_BANDS];
            for (out, v) in scaled.iter_mut().zip(frame) {
                *out = v / 10.0 + 2.0; // the scaling the embedding network was trained with
            }
            self.mel_frames.push_back(scaled);
            if self.mel_frames.len() > EMBED_FRAMES {
                self.mel_frames.pop_front();
            }
        }
        if self.mel_frames.len() < EMBED_FRAMES {
            return Ok(None);
        }
        let window: Vec<f32> = self.mel_frames.iter().flatten().copied().collect();
        let embedding = Self::run(
            &mut self.embedding,
            &[1, EMBED_FRAMES, MEL_BANDS, 1],
            window,
            "wake embedding",
        )?;
        let embedding: [f32; EMBED_DIM] = embedding
            .try_into()
            .map_err(|_| "wake embedding returned an unexpected shape".to_string())?;
        self.embeddings.push_back(embedding);
        if self.embeddings.len() > CLASSIFIER_WINDOW {
            self.embeddings.pop_front();
        }
        if self.embeddings.len() < CLASSIFIER_WINDOW {
            return Ok(None);
        }
        let features: Vec<f32> = self.embeddings.iter().flatten().copied().collect();
        let score = Self::run(
            &mut self.classifier,
            &[1, CLASSIFIER_WINDOW, EMBED_DIM],
            features,
            "wake phrase",
        )?;
        // An empty answer means the classifier is not the shape this engine expects. Saying "not
        // yet" here would leave Settings claiming to listen to a model that can never answer.
        score
            .first()
            .map(|s| Some(*s))
            .ok_or_else(|| "wake phrase returned no score".to_string())
    }

    fn reset(&mut self) {
        self.audio.clear();
        self.mel_frames.clear();
        self.embeddings.clear();
    }
}

#[cfg(test)]
#[path = "wake_model_tests.rs"]
mod tests;
