//! One-shot memory (`host_statistics64`), disk (`statvfs`), folder, and media source prechecks (`07` s3).
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, OpenOptions};
use std::path::{Component, Path, PathBuf};

use serde_json::{json, Value};

use super::run_types::{ClipLabelInput, SourcePathResolver, SourceRefInput};
use super::state::{corrupt_media_message, JobErrorCode, JobState};

pub const MIN_AVAILABLE_MEMORY_BYTES: u64 = 1536 * 1024 * 1024;
pub const DISK_HEADROOM_OVERHEAD_BYTES: u64 = 200 * 1024 * 1024;
const FORBIDDEN_OUTPUT_PREFIXES: &[&str] = &[
    "/System",
    "/Library",
    "/bin",
    "/sbin",
    "/usr",
    "/etc",
    "/private/etc",
    "/dev",
    "/proc",
];

pub fn required_free_disk_bytes(est_bytes: u64) -> u64 {
    est_bytes
        .saturating_mul(3)
        .saturating_add(DISK_HEADROOM_OVERHEAD_BYTES)
}

pub trait SystemProbe: Send + Sync {
    fn available_memory_bytes(&self) -> Result<u64, JobErrorCode>;
    fn available_disk_bytes(&self, dir: &Path) -> Result<u64, JobErrorCode>;
    fn verify_writable_dir(&self, dir: &Path) -> Result<(), JobErrorCode>;
    fn before_phase(&self, _phase: JobState) {}
}

#[derive(Default)]
pub struct OsSystemProbe;

impl SystemProbe for OsSystemProbe {
    fn available_memory_bytes(&self) -> Result<u64, JobErrorCode> {
        query_available_memory()
    }

    fn available_disk_bytes(&self, dir: &Path) -> Result<u64, JobErrorCode> {
        query_available_disk(dir)
    }

    fn verify_writable_dir(&self, dir: &Path) -> Result<(), JobErrorCode> {
        let probe_path = dir.join(format!(".exec-export-probe-{}", uuid::Uuid::new_v4()));
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600)
                .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
        }
        match opts.open(&probe_path) {
            Ok(file) => {
                drop(file);
                let _ = fs::remove_file(&probe_path);
                Ok(())
            }
            Err(err) => Err(match err.raw_os_error() {
                Some(libc::ENOSPC | libc::EDQUOT) => JobErrorCode::DiskFull,
                _ => JobErrorCode::PathDenied,
            }),
        }
    }
}

#[cfg(target_os = "macos")]
fn query_available_memory() -> Result<u64, JobErrorCode> {
    extern "C" {
        fn mach_host_self() -> libc::mach_port_t;
        fn mach_task_self() -> libc::mach_port_t;
        fn mach_port_deallocate(
            task: libc::mach_port_t,
            name: libc::mach_port_t,
        ) -> libc::kern_return_t;
        fn host_page_size(
            host: libc::mach_port_t,
            out_page_size: *mut libc::vm_size_t,
        ) -> libc::kern_return_t;
        fn host_statistics64(
            host_priv: libc::mach_port_t,
            flavor: libc::integer_t,
            host_info64_out: *mut libc::vm_statistics64,
            host_info64_out_cnt: *mut libc::mach_msg_type_number_t,
        ) -> libc::kern_return_t;
    }
    let host = unsafe { mach_host_self() };
    if host == 0 {
        return Err(JobErrorCode::Internal);
    }
    struct MachPortGuard(libc::mach_port_t);
    impl Drop for MachPortGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = mach_port_deallocate(mach_task_self(), self.0);
            }
        }
    }
    let _guard = MachPortGuard(host);

    let mut page_size: libc::vm_size_t = 0;
    if unsafe { host_page_size(host, &mut page_size) } != libc::KERN_SUCCESS || page_size == 0 {
        return Err(JobErrorCode::Internal);
    }
    let mut vm_stat: libc::vm_statistics64 = unsafe { std::mem::zeroed() };
    let mut count: libc::mach_msg_type_number_t = libc::HOST_VM_INFO64_COUNT;
    if unsafe { host_statistics64(host, libc::HOST_VM_INFO64, &mut vm_stat, &mut count) }
        != libc::KERN_SUCCESS
    {
        return Err(JobErrorCode::Internal);
    }
    let pages = u64::from(vm_stat.free_count).saturating_add(u64::from(vm_stat.inactive_count));
    Ok(pages.saturating_mul(page_size as u64))
}

#[cfg(not(target_os = "macos"))]
fn query_available_memory() -> Result<u64, JobErrorCode> {
    Ok(MIN_AVAILABLE_MEMORY_BYTES * 2)
}

#[cfg(unix)]
fn query_available_disk(dir: &Path) -> Result<u64, JobErrorCode> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let c_path = CString::new(dir.as_os_str().as_bytes()).map_err(|_| JobErrorCode::PathDenied)?;
    let mut stat = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    if unsafe { libc::statvfs(c_path.as_ptr(), stat.as_mut_ptr()) } != 0 {
        return Err(JobErrorCode::PathDenied);
    }
    let stat = unsafe { stat.assume_init() };
    let bsize = if stat.f_frsize > 0 {
        stat.f_frsize
    } else {
        stat.f_bsize
    };
    Ok((stat.f_bavail as u64).saturating_mul(bsize))
}

#[cfg(not(unix))]
fn query_available_disk(_dir: &Path) -> Result<u64, JobErrorCode> {
    Ok(u64::MAX / 2)
}

fn resolve_output_dir(
    requested: Option<&Path>,
    default_downloads: Option<&Path>,
) -> Result<PathBuf, JobErrorCode> {
    let raw = match (requested, default_downloads) {
        (Some(p), _) => p.to_path_buf(),
        (None, Some(d)) => d.to_path_buf(),
        (None, None) => {
            let home = std::env::var_os("HOME")
                .map(PathBuf::from)
                .filter(|p| p.is_absolute())
                .ok_or(JobErrorCode::PathDenied)?;
            let dl = home.join("Downloads");
            if !dl.exists() {
                let _ = fs::create_dir_all(&dl);
            }
            dl
        }
    };
    let s = raw.to_str().ok_or(JobErrorCode::PathDenied)?;
    if s.is_empty()
        || s.len() > 4096
        || s.contains('\0')
        || !raw.is_absolute()
        || raw.components().any(|c| matches!(c, Component::ParentDir))
    {
        return Err(JobErrorCode::PathDenied);
    }
    let canon = raw.canonicalize().map_err(|_| JobErrorCode::PathDenied)?;
    let canon_str = canon.to_str().ok_or(JobErrorCode::PathDenied)?;
    if FORBIDDEN_OUTPUT_PREFIXES
        .iter()
        .any(|p| canon_str == *p || canon_str.starts_with(&format!("{p}/")))
    {
        return Err(JobErrorCode::PathDenied);
    }
    let meta = canon
        .symlink_metadata()
        .map_err(|_| JobErrorCode::PathDenied)?;
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return Err(JobErrorCode::PathDenied);
    }
    Ok(canon)
}

fn corrupt_for_hash(clips: &[ClipLabelInput], hash: &str) -> (JobErrorCode, String) {
    let label = clips
        .iter()
        .find(|c| c.hash.as_deref() == Some(hash))
        .map_or(hash, |c| c.name.as_str());
    (JobErrorCode::CorruptMedia, corrupt_media_message(label))
}

pub struct PreparedExportInputs {
    pub out_dir: PathBuf,
    pub canon_job_dir: PathBuf,
    pub rewritten_spec: Value,
    pub resolved_sources: BTreeMap<String, PathBuf>,
}

fn fail_code(c: JobErrorCode) -> (JobErrorCode, String) {
    (c, c.user_message().to_owned())
}

#[allow(clippy::too_many_arguments)]
pub fn prepare_export_inputs(
    probe: &dyn SystemProbe,
    resolve_source: &SourcePathResolver,
    job_dir: &Path,
    requested_folder: Option<&Path>,
    default_downloads: Option<&Path>,
    est_bytes: u64,
    spec: &Value,
    clips: &[ClipLabelInput],
    media: &[SourceRefInput],
) -> Result<PreparedExportInputs, (JobErrorCode, String)> {
    if probe.available_memory_bytes().map_err(fail_code)? < MIN_AVAILABLE_MEMORY_BYTES {
        return Err(fail_code(JobErrorCode::NotEnoughMemory));
    }
    let out_dir = resolve_output_dir(requested_folder, default_downloads).map_err(fail_code)?;
    probe.verify_writable_dir(&out_dir).map_err(fail_code)?;
    if probe.available_disk_bytes(&out_dir).map_err(fail_code)?
        < required_free_disk_bytes(est_bytes)
    {
        return Err(fail_code(JobErrorCode::DiskFull));
    }
    let canon_job_dir = job_dir
        .canonicalize()
        .map_err(|_| fail_code(JobErrorCode::Internal))?;

    let mut roots = BTreeSet::new();
    roots.insert(canon_job_dir.to_string_lossy().into_owned());
    let mut resolved_sources = BTreeMap::new();

    for src in media {
        let key = format!("{}.{}", src.hash, src.ext);
        if resolved_sources.contains_key(&key) {
            continue;
        }
        let raw_path =
            resolve_source(&src.hash, &src.ext).map_err(|_| corrupt_for_hash(clips, &src.hash))?;
        let canon = raw_path
            .canonicalize()
            .map_err(|_| corrupt_for_hash(clips, &src.hash))?;
        if let Some(parent) = canon.parent() {
            roots.insert(parent.to_string_lossy().into_owned());
        }
        resolved_sources.insert(key, canon);
    }

    let mut rewritten = spec.clone();
    rewritten["mode"] = json!("export");
    rewritten["roots"] = json!(roots.into_iter().collect::<Vec<_>>());
    rewritten["jobDir"] = json!(canon_job_dir.to_string_lossy());
    rewritten["outDir"] = json!(canon_job_dir.to_string_lossy());
    rewritten["name"] = json!("output.part.mp4");
    for list_key in ["visual", "audio"] {
        if let Some(items) = rewritten.get_mut(list_key).and_then(Value::as_array_mut) {
            for item in items {
                if let Some(canon) = item
                    .get("path")
                    .and_then(Value::as_str)
                    .and_then(|raw_p| resolved_sources.get(raw_p))
                {
                    item["path"] = json!(canon.to_string_lossy());
                }
            }
        }
    }
    if let Some(overlays) = rewritten.get_mut("overlays").and_then(Value::as_array_mut) {
        for (idx, ov) in overlays.iter_mut().enumerate() {
            ov["file"] = json!(canon_job_dir.join(format!("ov{idx}.mov")).to_string_lossy());
        }
    }

    Ok(PreparedExportInputs {
        out_dir,
        canon_job_dir,
        rewritten_spec: rewritten,
        resolved_sources,
    })
}
