//! Standard known answers guard digest identity when the upstream backend changes.
use sha2::{Digest, Sha224, Sha256, Sha384, Sha512};

const EMPTY: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const ABC: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const TWO_BLOCKS: &[u8] = b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq";
const TWO_BLOCKS_SHA: &str = "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1";
const THREE_BLOCKS: &[u8] = b"abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu";
const THREE_BLOCKS_SHA: &str = "cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1";

#[test]
fn sha256_standard_known_answers_preserve_padding_boundaries() {
    assert_eq!(TWO_BLOCKS.len(), 56);
    assert_eq!(THREE_BLOCKS.len(), 112);
    for (input, expected) in [
        (&b""[..], EMPTY),
        (&b"abc"[..], ABC),
        (TWO_BLOCKS, TWO_BLOCKS_SHA),
        (THREE_BLOCKS, THREE_BLOCKS_SHA),
    ] {
        assert_eq!(format!("{:x}", Sha256::digest(input)), expected);
    }
}

#[test]
fn sha256_incremental_updates_preserve_block_and_padding_boundaries() {
    for (input, expected) in [
        (TWO_BLOCKS, TWO_BLOCKS_SHA),
        (THREE_BLOCKS, THREE_BLOCKS_SHA),
    ] {
        for width in [1, 3, 55, 56, 63, 64, 65, 127, 128, 129] {
            let mut hash = Sha256::new();
            hash.update([]);
            for chunk in input.chunks(width) {
                hash.update(chunk);
            }
            assert_eq!(
                format!("{:x}", hash.finalize()),
                expected,
                "chunk width {width}"
            );
        }
    }
}

#[test]
fn sha256_clone_and_reset_preserve_independent_state() {
    let mut original = Sha256::new();
    original.update(b"a");
    let mut cloned = original.clone();
    cloned.update(b"bc");
    assert_eq!(format!("{:x}", cloned.finalize()), ABC);
    original.update(b"bc");
    assert_eq!(format!("{:x}", original.finalize_reset()), ABC);
    assert_eq!(format!("{:x}", original.finalize_reset()), EMPTY);
    original.update(THREE_BLOCKS);
    assert_eq!(format!("{:x}", original.finalize()), THREE_BLOCKS_SHA);
}

#[test]
fn sha256_million_a_known_answer_matches_one_shot_and_incremental() {
    let input = vec![b'a'; 1_000_000];
    let expected = "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0";
    assert_eq!(format!("{:x}", Sha256::digest(&input)), expected);
    let mut hash = Sha256::new();
    for chunk in input.chunks(4_096) {
        hash.update(chunk);
    }
    assert_eq!(format!("{:x}", hash.finalize()), expected);
}

#[test]
fn other_sha_variants_keep_standard_abc_known_answers() {
    assert_eq!(
        format!("{:x}", Sha224::digest(b"abc")),
        "23097d223405d8228642a477bda255b32aadbce4bda0b3f7e36c9da7"
    );
    assert_eq!(format!("{:x}", Sha384::digest(b"abc")),
        "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7");
    assert_eq!(format!("{:x}", Sha512::digest(b"abc")),
        "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f");
}
