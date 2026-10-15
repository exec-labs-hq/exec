use super::*;

const LATIN: &[u8] =
    include_bytes!("../../../../../../packages/studio/test/fixtures/fonts/InterVariable-Latin.ttf");
const ARABIC: &[u8] = include_bytes!(
    "../../../../../../packages/studio/test/fixtures/fonts/NotoNaskhArabic-Regular.ttf"
);

// Captured from the unchanged extraction path before the checksum-work repair.
const LATIN_CANONICAL_SHA256: &str =
    "a050e9becd76e7a35e78035486c6bd195c559c52a1c7dc67cf75f89d5cffe1ed";
const ARABIC_CANONICAL_SHA256: &str =
    "e183b8e9a87c5e5b86f3d10361b272b3919b8870a379dd66f8e46fd76b56c73b";
const SIGNED_CANONICAL_SHA256: &str =
    "f231b8c0f3dc6febee0ca52cf61d7deed00f47b294969518c2373024b58885e2";

// TTC offsets are collection-relative, including the records of each member.
fn collection(first: &[u8], second: &[u8]) -> Vec<u8> {
    let second_offset = aligned(20 + first.len()).unwrap();
    let mut bytes = vec![0; second_offset + second.len()];
    bytes[..4].copy_from_slice(b"ttcf");
    bytes[4..8].copy_from_slice(&0x0001_0000u32.to_be_bytes());
    bytes[8..12].copy_from_slice(&2u32.to_be_bytes());
    bytes[12..16].copy_from_slice(&20u32.to_be_bytes());
    bytes[16..20].copy_from_slice(&(second_offset as u32).to_be_bytes());
    for (offset, font) in [(20, first), (second_offset, second)] {
        bytes[offset..offset + font.len()].copy_from_slice(font);
        let count = u16::from_be_bytes([font[4], font[5]]) as usize;
        for index in 0..count {
            let record = offset + 12 + index * 16 + 8;
            let absolute = word(&bytes, record).unwrap() + offset as u32;
            bytes[record..record + 4].copy_from_slice(&absolute.to_be_bytes());
        }
    }
    bytes
}

#[test]
fn selected_collection_face_has_identical_tables_and_valid_checksums() {
    let source = collection(LATIN, ARABIC);
    let extracted = extract_face(&source, 1).unwrap();
    let expected = Face::parse(ARABIC, 0).unwrap();
    let actual = Face::parse(&extracted, 0).unwrap();
    assert_eq!(actual.number_of_glyphs(), expected.number_of_glyphs());
    assert_eq!(actual.glyph_index('ع'), expected.glyph_index('ع'));
    assert_ne!(
        actual.number_of_glyphs(),
        Face::parse(LATIN, 0).unwrap().number_of_glyphs()
    );
    assert_eq!(checksum(&extracted), 0xB1B0_AFBA);
    let raw = actual.raw_face();
    for record in raw.table_records {
        assert_eq!(record.offset % 4, 0);
        let data = raw.table(record.tag).unwrap();
        let mut original = expected.raw_face().table(record.tag).unwrap().to_vec();
        let mut normalized = data.to_vec();
        if record.tag == HEAD {
            original[8..12].fill(0);
            normalized[8..12].fill(0);
        }
        assert_eq!(normalized, original, "{:?}", record.tag);
        assert_eq!(record.check_sum, checksum(&normalized));
    }
    assert_eq!(extract_face(&extracted, 0).unwrap(), extracted);
}

#[test]
fn standalone_face_does_not_accept_a_collection_index() {
    assert_eq!(extract_face(LATIN, 1), Err(FontError::Invalid));
    assert_eq!(extract_face(&[], 0), Err(FontError::Invalid));
}

#[test]
fn collection_header_and_index_are_bounded() {
    let mut source = collection(LATIN, ARABIC);
    assert_eq!(extract_face(&source, 2), Err(FontError::Invalid));
    assert_eq!(extract_face(&source[..15], 1), Err(FontError::Invalid));
    source[8..12].copy_from_slice(&257u32.to_be_bytes());
    assert_eq!(extract_face(&source, 0), Err(FontError::TooLarge));
    source[8..12].copy_from_slice(&2u32.to_be_bytes());
    source[4..8].copy_from_slice(&3u32.to_be_bytes());
    assert_eq!(extract_face(&source, 0), Err(FontError::Invalid));
}

#[test]
fn malformed_table_ranges_are_refused_before_allocation() {
    let mut font = LATIN.to_vec();
    font[20..24].copy_from_slice(&u32::MAX.to_be_bytes());
    assert_eq!(extract_face(&font, 0), Err(FontError::Invalid));
    let mut font = LATIN.to_vec();
    font[24..28].copy_from_slice(&u32::MAX.to_be_bytes());
    assert_eq!(extract_face(&font, 0), Err(FontError::Invalid));
}

#[test]
fn duplicate_tags_are_refused() {
    let mut font = LATIN.to_vec();
    let first = font[12..16].to_vec();
    font[28..32].copy_from_slice(&first);
    assert_eq!(extract_face(&font, 0), Err(FontError::Invalid));
}

#[test]
fn oversized_source_is_refused() {
    let source = vec![0; MAX_SOURCE_BYTES + 1];
    assert_eq!(extract_face(&source, 0), Err(FontError::TooLarge));
}

// Unknown tables survive normalization; the invalidated signature is omitted.
fn signed_face_with_odd_table() -> Vec<u8> {
    let face = Face::parse(LATIN, 0).unwrap();
    let raw = face.raw_face();
    let mut tables = raw
        .table_records
        .into_iter()
        .map(|record| (record.tag, raw.table(record.tag).unwrap()))
        .collect::<Vec<_>>();
    tables.push((DSIG, &[1, 2, 3, 4, 5]));
    tables.push((Tag::from_bytes(b"ZZZZ"), &[9, 7, 5]));
    tables.sort_by_key(|(tag, _)| *tag);
    let directory_bytes = 12 + 16 * tables.len();
    let length = directory_bytes
        + tables
            .iter()
            .map(|(_, bytes)| aligned(bytes.len()).unwrap())
            .sum::<usize>();
    let mut source = vec![0; length];
    source[..4].copy_from_slice(&LATIN[..4]);
    source[4..6].copy_from_slice(&(tables.len() as u16).to_be_bytes());
    let mut offset = directory_bytes;
    for (index, (tag, bytes)) in tables.iter().enumerate() {
        let record = 12 + 16 * index;
        source[record..record + 4].copy_from_slice(&tag.to_bytes());
        source[record + 8..record + 12].copy_from_slice(&(offset as u32).to_be_bytes());
        source[record + 12..record + 16].copy_from_slice(&(bytes.len() as u32).to_be_bytes());
        source[offset..offset + bytes.len()].copy_from_slice(bytes);
        offset += aligned(bytes.len()).unwrap();
    }
    source
}

#[test]
fn extraction_checksums_each_table_payload_once_and_preserves_canonical_faces() {
    use sha2::{Digest, Sha256};

    let ttc = collection(LATIN, ARABIC);
    let signed = signed_face_with_odd_table();
    let cases = [
        ("latin", LATIN, 0, LATIN_CANONICAL_SHA256),
        ("arabic", ARABIC, 0, ARABIC_CANONICAL_SHA256),
        (
            "collection-latin",
            ttc.as_slice(),
            0,
            LATIN_CANONICAL_SHA256,
        ),
        (
            "collection-arabic",
            ttc.as_slice(),
            1,
            ARABIC_CANONICAL_SHA256,
        ),
        (
            "signature-and-padding",
            signed.as_slice(),
            0,
            SIGNED_CANONICAL_SHA256,
        ),
    ];
    let mut actual_work = 0;
    let mut required_work = 0;
    for (name, source, index, expected_digest) in cases {
        CHECKSUM_INPUT_BYTES.with(|total| total.set(0));
        let normalized = extract_face(source, index).unwrap();
        let measured = CHECKSUM_INPUT_BYTES.with(|total| total.get());
        assert_eq!(
            format!("{:x}", Sha256::digest(&normalized)),
            expected_digest,
            "canonical bytes must remain unchanged for {name}"
        );
        let face = Face::parse(&normalized, 0).unwrap();
        let raw = face.raw_face();
        assert!(raw.table(DSIG).is_none());
        let directory_bytes = 12 + 16 * usize::from(raw.table_records.len());
        let table_bytes = raw
            .table_records
            .into_iter()
            .map(|record| record.length as usize)
            .sum::<usize>();
        actual_work += measured;
        required_work += directory_bytes + table_bytes;
        assert_eq!(checksum(&normalized), 0xB1B0_AFBA);
        for record in raw.table_records {
            assert_eq!(record.offset % 4, 0);
            let data = raw.table(record.tag).unwrap();
            let mut table = data.to_vec();
            if record.tag == HEAD {
                table[8..12].fill(0);
            }
            assert_eq!(checksum(&table), record.check_sum);
            let end = record.offset as usize + record.length as usize;
            let padded_end = record.offset as usize + aligned(record.length as usize).unwrap();
            assert!(normalized[end..padded_end].iter().all(|byte| *byte == 0));
        }
        if name == "signature-and-padding" {
            assert_eq!(raw.table(Tag::from_bytes(b"ZZZZ")), Some(&[9, 7, 5][..]));
        }
    }
    assert_eq!(
        actual_work, required_work,
        "table payloads must not be traversed again for the whole-font checksum"
    );
}
