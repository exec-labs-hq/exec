//! The repeated-scan case must run against fonts_scan_with_test_seam.rs first.
use super::*;

const FONT: &[u8] =
    include_bytes!("../../../../../../packages/studio/test/fixtures/fonts/InterVariable-Latin.ttf");

struct Cleanup(std::path::PathBuf);
impl Drop for Cleanup {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn repeated_scans_reuse_physical_faces_and_mint_fresh_public_font_ids() {
    let root = std::env::temp_dir().join(format!("exec-studio-font-scan-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let _cleanup = Cleanup(root.clone());
    let source = root.join("font.ttf");
    std::fs::write(&source, FONT).unwrap();
    let paths = BTreeSet::from([source]);
    let cache = root.join("cache");
    let first = scan_paths(&cache, paths.clone()).unwrap();
    let second = scan_paths(&cache, paths).unwrap();
    assert_eq!(first.files.len(), 1);
    assert_eq!(second.files.len(), 1);
    assert_ne!(first.files[0].id, second.files[0].id);
    assert_eq!(first.files[0].file, second.files[0].file);
    let faces = std::fs::read_dir(&cache)
        .unwrap()
        .filter(|entry| {
            entry
                .as_ref()
                .unwrap()
                .file_name()
                .to_string_lossy()
                .ends_with(".sfnt")
        })
        .count();
    assert_eq!(faces, 1);
    assert_eq!(
        file_io::read(
            &cache,
            Path::new(&first.files[0].file),
            sfnt::MAX_FACE_BYTES
        )
        .unwrap(),
        sfnt::extract_face(FONT, 0).unwrap()
    );
    std::fs::remove_dir_all(root).unwrap();
}
