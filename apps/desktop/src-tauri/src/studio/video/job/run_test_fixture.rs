use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use exec_domain::operation::process::ChildProcessRegistry;
use exec_domain::reliability::ServiceError;
use serde_json::json;

use super::precheck::{OsSystemProbe, SystemProbe};
use super::registry::{ExportEventPayload, JobRegistry, KeepAwakeBackend};
use super::run_types::{
    ClipLabelInput, ExportJobRequest, ExportRunDeps, RevealMetaInput, SourceRefInput,
};
use super::state::{JobErrorCode, JobState};
use crate::studio::video::helper::HelperConfig;

pub(super) const FAKE_EXPORT_HELPER_PL: &str = r#"#!/usr/bin/perl
use strict;
use warnings;
$| = 1;
my ($mode, $req_path, $res_path) = ($ARGV[0] // '', '', '');
for (my $i = 1; $i < @ARGV; $i++) {
  $req_path = $ARGV[++$i] if $ARGV[$i] eq '--request';
  $res_path = $ARGV[++$i] if $ARGV[$i] eq '--result';
}
open my $rf, '<', $req_path or die "open req: $!";
local $/; my $raw = <$rf>; close $rf;
sub write_res { open my $fh, '>', $res_path or die $!; print $fh $_[0]; close $fh; }
my ($sc) = $raw =~ /"testScenario"\s*:\s*"([^"]+)"/;
$sc //= 'happy';
my ($mk) = $raw =~ /"testMarker"\s*:\s*"([^"]+)"/;
if ($mk) { open my $mf, '>', $mk or die $!; print $mf "$$\n"; close $mf; }

if ($sc eq 'ignore_sigterm') {
  $SIG{TERM} = 'IGNORE';
  print qq({"event":"progress","phase":"encode","pct":5}\n);
  sleep 30; exit 0;
} elsif ($sc eq 'grandchild') {
  $SIG{TERM} = 'IGNORE';
  my $pid = fork();
  if ($pid == 0) { $SIG{TERM} = 'IGNORE'; sleep 30; exit 0; }
  if ($mk) { open my $mf, '>', $mk or die $!; print $mf "$$,$pid\n"; close $mf; }
  print qq({"event":"progress","phase":"encode","pct":5}\n);
  sleep 30; exit 0;
} elsif ($sc eq 'hang') {
  print qq({"event":"progress","phase":"encode","pct":5}\n);
  sleep 30; exit 0;
} elsif ($sc eq 'line_cap') {
  print "x" x (1024 * 1024);
  sleep 5; exit 0;
} elsif ($sc eq 'nonzero' && $mode eq 'export') {
  print STDERR "encoder exploded\n";
  exit 7;
} elsif ($sc eq 'sigkill_self' && $mode eq 'export') {
  my ($jdir) = $raw =~ /"jobDir"\s*:\s*"([^"]+)"/;
  open my $pf, '>', "$jdir/half.mp4.part" or die $!; print $pf "HALF"; close $pf;
  print qq({"event":"progress","phase":"encode","pct":40}\n);
  kill 9, $$;
  sleep 5; exit 0;
} elsif ($sc eq 'result_oom' && $mode eq 'export') {
  write_res(qq({"ok":false,"code":"not_enough_memory","message":"Memory is critical."}));
  exit 3;
} elsif ($sc eq 'result_disk_full' && $mode eq 'export') {
  write_res(qq({"ok":false,"code":"disk_full","message":"No space left."}));
  exit 3;
} elsif ($sc eq 'corrupt_clip' && $mode eq 'export') {
  write_res(qq({"ok":false,"code":"corrupt_media","message":"Source video for clip 'c_hero' could not be parsed."}));
  exit 3;
}

if ($mode eq 'capture') {
  my ($out) = $raw =~ /"out"\s*:\s*"([^"]+)"/;
  my ($sf) = $raw =~ /"startF"\s*:\s*(\d+)/;
  my ($ef) = $raw =~ /"endF"\s*:\s*(\d+)/;
  print qq({"event":"progress","phase":"capture","pct":50}\n);
  open my $of, '>', $out or die "open ov: $!"; print $of "FAKE_OV_MOV"; close $of;
  print qq({"event":"progress","phase":"capture","pct":100}\n);
  write_res(qq({"ok":true,"frames":[],"overlays":[{"file":"$out","startF":$sf,"endF":$ef,"codec":"hevcAlpha","bytes":11}]}));
  exit 0;
} elsif ($mode eq 'export') {
  my ($jdir) = $raw =~ /"jobDir"\s*:\s*"([^"]+)"/;
  my ($name) = $raw =~ /"name"\s*:\s*"([^"]+)"/;
  $name .= '.mp4' unless $name =~ /\.mp4$/i;
  my $final = "$jdir/$name";
  open my $pf, '>', "$final.part" or die $!; print $pf "FAKE_MP4_PAYLOAD_BYTES"; close $pf;
  for my $p (10, 20, 30, 40, 50, 60, 70, 80, 95) {
    print qq({"event":"progress","phase":"encode","pct":$p}\n);
  }
  print qq({"event":"progress","phase":"verify","pct":99}\n);
  rename("$final.part", $final) or die $!;
  write_res(qq({"ok":true,"file":"$final","bytes":22,"durationMs":3000,"frames":90,"loudness":-14.2}));
  exit 0;
}
exit 2;
"#;

#[derive(Default)]
pub(super) struct FakeAwake(pub(super) Mutex<Vec<bool>>);
impl KeepAwakeBackend for FakeAwake {
    fn set(&self, active: bool) -> bool {
        self.0.lock().unwrap().push(active);
        active
    }
}

pub(super) struct ConfigurableProbe {
    pub(super) mem_bytes: u64,
    pub(super) disk_bytes: u64,
    pub(super) phase_hook: Option<Box<dyn Fn(JobState) + Send + Sync>>,
}

impl SystemProbe for ConfigurableProbe {
    fn available_memory_bytes(&self) -> Result<u64, JobErrorCode> {
        Ok(self.mem_bytes)
    }
    fn available_disk_bytes(&self, _dir: &Path) -> Result<u64, JobErrorCode> {
        Ok(self.disk_bytes)
    }
    fn verify_writable_dir(&self, dir: &Path) -> Result<(), JobErrorCode> {
        OsSystemProbe.verify_writable_dir(dir)
    }
    fn before_phase(&self, phase: JobState) {
        if let Some(hook) = &self.phase_hook {
            hook(phase);
        }
    }
}

pub(super) struct RunHarness {
    pub(super) root: PathBuf,
    pub(super) app_data: PathBuf,
    pub(super) media_dir: PathBuf,
    pub(super) downloads_dir: PathBuf,
    pub(super) helper_bin: PathBuf,
    pub(super) awake: Arc<FakeAwake>,
    pub(super) registry: Arc<JobRegistry>,
    pub(super) events: Arc<Mutex<Vec<ExportEventPayload>>>,
}

impl RunHarness {
    pub(super) fn new(label: &str) -> Self {
        let raw_root = std::env::temp_dir().join(format!(
            "exec-export-run-{label}-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&raw_root).unwrap();
        let root = raw_root.canonicalize().unwrap();
        let app_data = root.join("app-data");
        let media_dir = root.join("media");
        let downloads_dir = root.join("Downloads");
        for d in [&app_data, &media_dir, &downloads_dir] {
            fs::create_dir_all(d).unwrap();
        }
        let helper_bin = root.join("fake-exec-media");
        fs::write(&helper_bin, FAKE_EXPORT_HELPER_PL).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&helper_bin, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let awake = Arc::new(FakeAwake::default());
        let registry = JobRegistry::new(awake.clone());
        Self {
            root,
            app_data,
            media_dir,
            downloads_dir,
            helper_bin,
            awake,
            registry,
            events: Arc::new(Mutex::new(Vec::new())),
        }
    }

    pub(super) fn put_blob(&self, hash: &str, ext: &str) -> PathBuf {
        let p = self.media_dir.join(format!("{hash}.{ext}"));
        fs::write(&p, b"FAKE_SOURCE_MEDIA_BYTES").unwrap();
        p
    }

    pub(super) fn base_request(&self, job_id: &str, hash: &str) -> ExportJobRequest {
        ExportJobRequest {
            job_id: job_id.to_owned(),
            project_id: "cp_11111111-1111-1111-1111-111111111111".into(),
            project_title: "My Launch Cut!".into(),
            custom_name: None,
            requested_folder: None,
            default_downloads_dir: Some(self.downloads_dir.clone()),
            timestamp_override: Some("20261120-1900".into()),
            plan_hash: "a".repeat(64),
            est_bytes: 10 * 1024 * 1024,
            spec: json!({
                "v": 1,
                "roots": [],
                "jobDir": "",
                "outDir": "",
                "name": "",
                "settings": {"width": 1280, "height": 720, "fps": 30, "videoKbps": 3000, "audioKbps": 192, "keyframeSec": 2},
                "durationF": 90,
                "visual": [{"id": "c_hero", "track": 0, "kind": "video", "path": format!("{hash}.mp4"), "startF": 0, "durF": 90, "inMs": 0, "speed": 1.0, "fit": "cover"}],
                "overlays": [],
                "audio": [],
            }),
            motion_spans: Vec::new(),
            capture_page: None,
            clips: vec![ClipLabelInput {
                id: "c_hero".into(),
                name: "Hero Clip".into(),
                hash: Some(hash.into()),
                ext: Some("mp4".into()),
            }],
            media: vec![SourceRefInput {
                hash: hash.into(),
                ext: "mp4".into(),
            }],
            reveal_meta: Some(RevealMetaInput {
                thread_id: "th_1".into(),
                local_epoch: 1,
                account_epoch: 1,
            }),
        }
    }

    pub(super) fn deps(&self, probe: Arc<dyn SystemProbe>) -> ExportRunDeps {
        let mut cfg = HelperConfig::new(self.helper_bin.clone(), self.app_data.clone());
        cfg.cancel_grace = Duration::from_millis(150);
        cfg.process_registry = ChildProcessRegistry::new();
        let media_dir = self.media_dir.clone();
        let events = self.events.clone();
        ExportRunDeps {
            config: cfg,
            derive: None,
            probe,
            resolve_source: Arc::new(move |hash, ext| {
                let candidate = media_dir.join(format!("{hash}.{ext}"));
                if candidate.is_file() {
                    Ok(candidate)
                } else {
                    Err(ServiceError::new("not_found", "missing", false))
                }
            }),
            on_complete: Arc::new(|path| {
                Box::pin(async move {
                    assert!(
                        path.is_file(),
                        "final MP4 must exist before viewer handle registration"
                    );
                    Ok("f".repeat(64))
                })
            }),
            on_event: Arc::new(move |ev| events.lock().unwrap().push(ev)),
        }
    }
}

impl Drop for RunHarness {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
