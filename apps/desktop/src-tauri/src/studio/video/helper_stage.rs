//! Private `0700` page + vendor JS staging and canonical `assets`/`roots` builder for `exec-media`.

use std::collections::{btree_map::Entry, BTreeMap, BTreeSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;
use serde_json::{Map, Value};

use super::helper_call::CapturePageSpec;
use super::helper_fs::JobDirGuard;
use crate::studio::{
    host::errors,
    manifest,
    media_scheme::{motion::read_verified_font, motion3d::read_verified_glb},
};

const MAX_CAPTURE_FONT_BYTES: usize = 64 * 1024 * 1024;
const MAX_CAPTURE_GLB_BYTES: usize = 128 * 1024 * 1024;
const MOTION3D_VENDORS: [&str; 3] = [
    "motion3d-host-bridge.js",
    "motion3d-runtime.iife.js",
    "motion3d-realm.html",
];

const VENDOR_HF_RUNTIME: &[u8] =
    include_bytes!("../../../../../../packages/editor/vendor/hf-runtime.iife.js");
const VENDOR_GSAP: &[u8] = include_bytes!("../../../../../../packages/editor/vendor/gsap.min.js");
const VENDOR_EXEC_KIT: &[u8] =
    include_bytes!("../../../../../../packages/editor/vendor/exec-kit.iife.js");

const VENDOR_FILES: [(&str, &[u8]); 3] = [
    ("hf-runtime.iife.js", VENDOR_HF_RUNTIME),
    ("gsap.min.js", VENDOR_GSAP),
    ("exec-kit.iife.js", VENDOR_EXEC_KIT),
];

pub(super) struct StagedCapturePage {
    pub(super) canon_job_dir: PathBuf,
    pub(super) page_dir: PathBuf,
    pub(super) roots: Vec<String>,
    pub(super) assets: Map<String, Value>,
}

#[path = "helper_csp.rs"]
mod helper_csp;
pub(in crate::studio::video) use helper_csp::inject_execmedia_csp;

fn create_private_subdir(path: &Path) -> Result<(), ServiceError> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path).map_err(|_| {
        ServiceError::new("unavailable", "Could not stage capture directory.", false)
    })?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).map_err(|_| {
            ServiceError::new("unavailable", "Could not secure capture directory.", false)
        })?;
    }
    Ok(())
}

fn write_private_file(path: &Path, bytes: &[u8]) -> Result<(), ServiceError> {
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
    }
    let mut file = opts
        .open(path)
        .map_err(|_| ServiceError::new("unavailable", "Could not stage capture file.", false))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = file.set_permissions(fs::Permissions::from_mode(0o600));
    }
    file.write_all(bytes)
        .and_then(|()| file.flush())
        .map_err(|_| ServiceError::new("unavailable", "Could not write capture file.", false))
}

fn read_regular_vendor_override(dir: &Path, name: &str) -> Option<Vec<u8>> {
    let candidate = dir.join(name);
    let meta = candidate.symlink_metadata().ok()?;
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > 8 * 1024 * 1024 {
        return None;
    }
    fs::read(candidate).ok()
}

fn stage_verified_blob(
    page_dir: &Path,
    item_path: &Path,
    ext: &str,
    staged: &mut BTreeMap<String, PathBuf>,
    total_bytes: &mut usize,
    cap: usize,
) -> Result<PathBuf, ServiceError> {
    let name = item_path.file_name().ok_or_else(errors::invalid)?;
    let hash = item_path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|h| manifest::sha1_hex(h))
        .ok_or_else(errors::invalid)?;
    if let Entry::Occupied(existing) = staged.entry(hash.to_owned()) {
        return Ok(existing.get().clone());
    }
    let parent = item_path.parent().ok_or_else(errors::invalid)?;
    let bytes = if ext == "glb" {
        read_verified_glb(parent, Path::new(name), hash)?
    } else {
        read_verified_font(parent, Path::new(name), hash)?
    };
    *total_bytes += bytes.len();
    if *total_bytes > cap {
        return Err(errors::too_large());
    }
    let dest = page_dir.join(format!("{hash}.{ext}"));
    write_private_file(&dest, &bytes)?;
    Ok(staged.entry(hash.to_owned()).or_insert(dest).clone())
}

pub(super) fn stage_capture_page(
    job_dir: &JobDirGuard,
    spec: &CapturePageSpec,
) -> Result<StagedCapturePage, ServiceError> {
    let canon_job_dir = job_dir
        .path()
        .canonicalize()
        .map_err(|_| ServiceError::new("unavailable", "Could not resolve job directory.", false))?;
    let page_dir = canon_job_dir.join("page");
    let vendor_dir = page_dir.join("vendor");
    create_private_subdir(&page_dir)?;
    create_private_subdir(&vendor_dir)?;

    let html_with_csp = inject_execmedia_csp(&spec.html, spec.needs_motion3d);
    write_private_file(&page_dir.join("index.html"), html_with_csp.as_bytes())?;

    let mut roots = BTreeSet::new();
    roots.insert(canon_job_dir.to_string_lossy().into_owned());
    let mut assets = Map::new();

    for (name, embedded) in VENDOR_FILES {
        let dest = vendor_dir.join(name);
        let override_bytes = spec
            .vendor_dir_override
            .as_deref()
            .and_then(|dir| read_regular_vendor_override(dir, name));
        match override_bytes {
            Some(bytes) => write_private_file(&dest, &bytes)?,
            None => write_private_file(&dest, embedded)?,
        }
        assets.insert(
            format!("vendor/{name}"),
            Value::String(dest.to_string_lossy().into_owned()),
        );
    }
    if spec.needs_motion3d {
        let stage_started = std::time::Instant::now();
        super::motion3d_component::check_enabled()?;
        let app_data_dir = job_dir
            .path()
            .parent()
            .and_then(Path::parent)
            .ok_or_else(|| {
                ServiceError::new("unavailable", "Could not resolve app data.", false)
            })?;
        for name in MOTION3D_VENDORS {
            let bytes = match spec.vendor_dir_override.as_deref() {
                Some(dir) => super::motion3d_component::read_verified_from_dir(dir, name)?.1,
                None => {
                    super::motion3d_component::read_verified_runtime_file(app_data_dir, name)?.1
                }
            };
            let dest = vendor_dir.join(name);
            write_private_file(&dest, &bytes)?;
            assets.insert(
                format!("vendor/{name}"),
                Value::String(dest.to_string_lossy().into_owned()),
            );
        }
        exec_runtime_metrics::observe(
            exec_runtime_metrics::VIDEO_MOTION3D_STAGE_DURATION_SECONDS,
            stage_started.elapsed().as_secs_f64(),
            &[("stage", "capture_stage")],
        );
    }

    let (mut staged_fonts, mut font_bytes) = (BTreeMap::new(), 0);
    let (mut staged_glbs, mut glb_bytes) = (BTreeMap::new(), 0);
    for item in &spec.assets {
        if item.key.is_empty() || item.key.contains("..") || item.key.starts_with('/') {
            return Err(ServiceError::new(
                "invalid_arguments",
                "Capture asset key is invalid.",
                false,
            ));
        }
        let meta = item.path.symlink_metadata().map_err(|_| {
            ServiceError::new("not_found", "A referenced media item was not found.", false)
        })?;
        if !meta.is_file() || meta.file_type().is_symlink() {
            return Err(ServiceError::new(
                "not_found",
                "A referenced media item was not found.",
                false,
            ));
        }
        if item
            .path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("woff2") || e.eq_ignore_ascii_case("glb"))
        {
            let is_glb = item
                .path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("glb"));
            let path = if is_glb {
                stage_verified_blob(
                    &page_dir,
                    &item.path,
                    "glb",
                    &mut staged_glbs,
                    &mut glb_bytes,
                    MAX_CAPTURE_GLB_BYTES,
                )?
            } else {
                stage_verified_blob(
                    &page_dir,
                    &item.path,
                    "woff2",
                    &mut staged_fonts,
                    &mut font_bytes,
                    MAX_CAPTURE_FONT_BYTES,
                )?
            };
            assets.insert(
                item.key.clone(),
                Value::String(path.to_string_lossy().into_owned()),
            );
            continue;
        }
        let canon = item.path.canonicalize().map_err(|_| {
            ServiceError::new("not_found", "A referenced media item was not found.", false)
        })?;
        let parent = canon.parent().ok_or_else(|| {
            ServiceError::new("unavailable", "Media root could not be resolved.", false)
        })?;
        roots.insert(parent.to_string_lossy().into_owned());
        assets.insert(
            item.key.clone(),
            Value::String(canon.to_string_lossy().into_owned()),
        );
    }

    Ok(StagedCapturePage {
        canon_job_dir,
        page_dir,
        roots: roots.into_iter().collect(),
        assets,
    })
}

#[cfg(test)]
#[path = "helper_stage_tests.rs"]
mod tests;
