//! Placeholder embedder + cosine similarity (feature spec T11 "Add hybrid
//! retrieval"). The real embedding model / pgvector-inspired index strategy is
//! explicitly deferred to a separate planning discussion (see the feature
//! spec's Open Questions). This module exists so the retrieval *pipeline*
//! (embed → store → cosine-rank → fuse with lexical/metadata) is real and
//! testable today; swapping in a real model only means replacing `embed()`.

const DIM: usize = 64;

/// Deterministic bag-of-words hashing embedder: every token hashes into one
/// of `DIM` buckets, the resulting vector is L2-normalized. Same text always
/// embeds to the same vector; semantically related short texts sharing
/// vocabulary land closer together than unrelated ones. Not a real semantic
/// embedding — a clearly-labeled stand-in.
pub fn embed(text: &str) -> Vec<f32> {
    let mut v = vec![0f32; DIM];
    for tok in tokenize(text) {
        let idx = (fnv1a(&tok) as usize) % DIM;
        v[idx] += 1.0;
    }
    normalize(&mut v);
    v
}

pub fn cosine(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    let mut dot = 0f32;
    let mut na = 0f32;
    let mut nb = 0f32;
    for i in 0..a.len() {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    if na == 0.0 || nb == 0.0 {
        return 0.0;
    }
    dot / (na.sqrt() * nb.sqrt())
}

fn normalize(v: &mut [f32]) {
    let norm: f32 = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 0.0 {
        for x in v.iter_mut() {
            *x /= norm;
        }
    }
}

fn tokenize(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| t.len() > 1)
        .map(|t| t.to_string())
        .collect()
}

fn fnv1a(s: &str) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in s.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identical_text_embeds_identically() {
        let a = embed("payment retry policy was debated");
        let b = embed("payment retry policy was debated");
        assert_eq!(a, b);
        assert!((cosine(&a, &b) - 1.0).abs() < 1e-4);
    }

    #[test]
    fn related_text_scores_higher_than_unrelated() {
        let base = embed("payment retry policy discussion with sam");
        let related = embed("sam discussed the payment retry policy again");
        let unrelated = embed("the weather forecast for tomorrow is sunny");
        assert!(cosine(&base, &related) > cosine(&base, &unrelated));
    }
}
