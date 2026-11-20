//! Private `0700` page + vendor JS staging and canonical `assets`/`roots` builder for `exec-media`.

use std::collections::BTreeSet;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;
use serde_json::{Map, Value};

use super::helper_call::CapturePageSpec;
use super::helper_fs::JobDirGuard;

const VENDOR_HF_RUNTIME: &[u8] =
    include_bytes!("../../../../../../packages/video/vendor/hf-runtime.iife.js");
const VENDOR_GSAP: &[u8] = include_bytes!("../../../../../../packages/video/vendor/gsap.min.js");
const VENDOR_EXEC_KIT: &[u8] =
    include_bytes!("../../../../../../packages/video/vendor/exec-kit.iife.js");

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

pub(super) fn inject_execmedia_csp(html: &str) -> String {
    if html.contains("exec-studio:") && !html.contains("execmedia:") {
        return html.replace("exec-studio:", "exec-studio: execmedia:");
    }
    if html.contains("execmedia:") {
        return html.to_owned();
    }
    let meta = r#"<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'self' execmedia:; style-src 'unsafe-inline' 'self' execmedia:; img-src 'self' data: blob: execmedia:; media-src 'self' blob: execmedia:; font-src 'self' data: execmedia:; connect-src 'none'">"#;
    if let Some(pos) = html.find("<head>") {
        let split = pos + "<head>".len();
        format!("{}{meta}{}", &html[..split], &html[split..])
    } else {
        format!("{meta}{html}")
    }
}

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

    let html_with_csp = inject_execmedia_csp(&spec.html);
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
