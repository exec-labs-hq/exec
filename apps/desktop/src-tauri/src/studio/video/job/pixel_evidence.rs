//! Diagnostic only: when `EXEC_CI_KEEP_ARTIFACTS` names a directory, keeps the files of the pixel path
//! (exported MP4, decoded PNG, converted BMP) so the same MP4 can be decoded on another machine.
use std::fs;
use std::path::Path;

pub(super) fn keep(tag: &str, at_ms: u64, mp4: &Path, png: &Path, bmp: &Path, rgb: [u8; 3]) {
    let Some(root) = std::env::var_os("EXEC_CI_KEEP_ARTIFACTS") else {
        return;
    };
    let dir = Path::new(&root).join(tag);
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    for (src, name) in [(mp4, "export.mp4"), (png, "frame.png"), (bmp, "frame.bmp")] {
        let _ = fs::copy(src, dir.join(name));
    }
    let _ = fs::write(dir.join("at_ms"), at_ms.to_string());
    let _ = fs::write(dir.join("test_rgb"), format!("{rgb:?}"));
}
