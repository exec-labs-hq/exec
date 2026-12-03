//! Freeze the production baseline once applications can record it.

use sha2::{Digest, Sha256};

#[test]
fn production_baseline_keeps_its_checksum() {
    let sql = concat!(
        include_str!("../migrations/0001_production_baseline.sql"),
        include_str!("../src/search/note_search.sql"),
    );
    let checksum = format!("{:x}", Sha256::digest(sql.as_bytes()));
    assert_eq!(
        checksum, "805651adc00a750803fb21cf3a192939014552952c1c6d823e84256862065e57",
        "Add a migration instead of editing the released baseline"
    );
}
