use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use exec_domain::operation::process::ChildProcessRegistry;
use serde_json::{json, Value};

use super::helper::{
    run_helper, HelperConfig, HelperError, HelperMode, HelperProgress, HELPER_MINIMAL_PATH,
};
use super::helper_io::{MAX_STDERR_TAIL_BYTES, MAX_STDOUT_LINE_BYTES};
use super::job::cancel::CancelToken;
use super::video_tmp_root;

pub(super) const FAKE_HELPER_PL: &str = r#"#!/usr/bin/perl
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
my ($sc) = $raw =~ /"scenario"\s*:\s*"([^"]+)"/;
my ($mk) = $raw =~ /"marker"\s*:\s*"([^"]+)"/;
my $mode_oct = sprintf("%04o", (stat($req_path))[2] & 07777);
sub write_res { open my $fh, '>', $res_path or die $!; print $fh $_[0]; close $fh; }
sub write_mk { return unless $mk; open my $fh, '>', $mk or die $!; print $fh $_[0]; close $fh; }
if ($sc eq 'ok') {
  print qq({"event":"progress","phase":"encode","pct":25}\n);
  print qq({"event":"progress","phase":"encode","pct":100}\n);
  write_res(qq({"ok":true,"mode":"$mode","reqMode":"$mode_oct"}));
  exit 0;
} elsif ($sc eq 'line_cap') {
  print "a" x (1024 * 1024);
  sleep 5;
  exit 0;
} elsif ($sc eq 'stderr_tail') {
  print STDERR ("x" x (24 * 1024)) . "END_MARKER\n";
  write_res(qq({"ok":false,"code":"export_failed","message":"synthetic fail"}));
  exit 3;
} elsif ($sc eq 'env_dump') {
  my @pairs;
  for my $k (sort keys %ENV) {
    my $v = $ENV{$k}; $v =~ s/\\/\\\\/g; $v =~ s/"/\\"/g;
    push @pairs, qq("$k":"$v");
  }
  write_res('{"ok":true,"env":{' . join(',', @pairs) . '}}');
  exit 0;
} elsif ($sc eq 'ignore_sigterm') {
  $SIG{TERM} = 'IGNORE';
  write_mk("$$\n");
  print qq({"event":"progress","phase":"encode","pct":1}\n);
  sleep 30;
  exit 0;
} elsif ($sc eq 'grandchild_ignore_sigterm') {
  $SIG{TERM} = 'IGNORE';
  my $child = fork();
  if ($child == 0) {
    $SIG{TERM} = 'IGNORE';
    open STDIN, '<', '/dev/null'; open STDOUT, '>', '/dev/null'; open STDERR, '>', '/dev/null';
    sleep 30;
    exit 0;
  }
  write_mk("$$,$child\n");
  print qq({"event":"progress","phase":"encode","pct":1}\n);
  sleep 30;
  exit 0;
} elsif ($sc eq 'hang') {
  write_mk("$$\n");
  print qq({"event":"progress","phase":"encode","pct":1}\n);
  sleep 30;
  exit 0;
} elsif ($sc eq 'honor_sigterm') {
  $SIG{TERM} = sub { write_res(qq({"ok":false,"code":"cancelled","message":"cancelled"})); exit 4; };
  write_mk("$$\n");
  print qq({"event":"progress","phase":"encode","pct":1}\n);
  sleep 30;
  exit 0;
} elsif ($sc eq 'orphan_grandchild') {
  my $child = fork();
  if ($child == 0) {
    open STDIN, '<', '/dev/null'; open STDOUT, '>', '/dev/null'; open STDERR, '>', '/dev/null';
    sleep 30;
    exit 0;
  }
  write_mk("$$,$child\n");
  write_res(qq({"ok":true}));
  exit 0;
}
exit 2;
"#;

pub(super) struct TestEnv {
    pub(super) root: PathBuf,
    pub(super) app_data: PathBuf,
    pub(super) helper_bin: PathBuf,
}

impl TestEnv {
    pub(super) fn new(label: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "exec-video-helper-{label}-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        let app_data = root.join("app-data");
        fs::create_dir_all(&app_data).expect("create app_data");
        let helper_bin = root.join("fake-exec-media");
        fs::write(&helper_bin, FAKE_HELPER_PL).expect("write fake helper");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&helper_bin, fs::Permissions::from_mode(0o755))
                .expect("chmod fake helper");
        }
        Self {
            root,
            app_data,
            helper_bin,
        }
    }

    pub(super) fn config(&self) -> HelperConfig {
        let mut cfg = HelperConfig::new(self.helper_bin.clone(), self.app_data.clone());
        cfg.cancel_grace = Duration::from_millis(150);
        cfg.process_registry = ChildProcessRegistry::new();
        cfg
    }
}

impl Drop for TestEnv {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

pub(super) fn read_pids(marker: &Path) -> Vec<u32> {
    fs::read_to_string(marker)
        .expect("read marker")
        .trim()
        .split(',')
        .map(|part| part.parse::<u32>().expect("pid"))
        .collect()
}

#[test]
fn default_deadlines_match_contract() {
    let expected = [
        (HelperMode::Probe, 15),
        (HelperMode::Derive, 120),
        (HelperMode::Frame, 15),
        (HelperMode::AudioExtract, 120),
        (HelperMode::Check, 60),
        (HelperMode::Capture, 600),
        (HelperMode::Export, 1800),
        (HelperMode::Bounce, 300),
    ];
    for (mode, secs) in expected {
        assert_eq!(mode.default_deadline(), Duration::from_secs(secs));
    }
}

#[tokio::test]
async fn happy_path_progress_request_mode_0600_and_cleanup() {
    let env = TestEnv::new("ok");
    let cfg = env.config();
    let seen = Arc::new(Mutex::new(Vec::<HelperProgress>::new()));
    let sink = seen.clone();
    let out = run_helper(
        &cfg,
        "job-ok",
        HelperMode::Probe,
        json!({"v": 1, "scenario": "ok"}),
        CancelToken::new(),
        move |p| sink.lock().unwrap().push(p),
    )
    .await
    .expect("happy path succeeds");
    assert_eq!(out.result["mode"], "probe");
    assert_eq!(out.result["reqMode"], "0600");
    let progress = seen.lock().unwrap();
    assert_eq!(progress.len(), 2);
    assert_eq!(progress[0].pct, 25);
    assert_eq!(progress[1].pct, 100);
    assert_eq!(cfg.process_registry.live_group_count(), 0);
    assert!(!video_tmp_root(&env.app_data).join("job-ok").exists());
}

#[tokio::test]
async fn stdout_line_cap_rejects_oversized_line_without_oom() {
    let env = TestEnv::new("line-cap");
    let cfg = env.config();
    let err = run_helper(
        &cfg,
        "job-linecap",
        HelperMode::Export,
        json!({"v": 1, "scenario": "line_cap"}),
        CancelToken::new(),
        |_| {},
    )
    .await
    .expect_err("oversized stdout line must fail");
    assert!(matches!(
        err,
        HelperError::StdoutLineLimitExceeded { limit, .. } if limit == MAX_STDOUT_LINE_BYTES
    ));
    assert_eq!(cfg.process_registry.live_group_count(), 0);
    assert!(!video_tmp_root(&env.app_data).join("job-linecap").exists());
}

#[tokio::test]
async fn stderr_tail_caps_at_16_kib_and_preserves_end() {
    let env = TestEnv::new("stderr");
    let cfg = env.config();
    let err = run_helper(
        &cfg,
        "job-stderr",
        HelperMode::Export,
        json!({"v": 1, "scenario": "stderr_tail"}),
        CancelToken::new(),
        |_| {},
    )
    .await
    .expect_err("exit 3 must fail");
    match err {
        HelperError::HelperReported {
            code,
            exit_code,
            stderr_tail,
            ..
        } => {
            assert_eq!(code, "export_failed");
            assert_eq!(exit_code, Some(3));
            assert!(stderr_tail.len() <= MAX_STDERR_TAIL_BYTES);
            assert!(stderr_tail.ends_with("END_MARKER\n"));
        }
        other => panic!("unexpected error: {other:?}"),
    }
    assert!(!video_tmp_root(&env.app_data).join("job-stderr").exists());
}

#[tokio::test]
async fn env_allow_list_strips_parent_secrets_and_isolates_dirs() {
    let env = TestEnv::new("env");
    let cfg = env.config();
    let out = run_helper(
        &cfg,
        "job-env",
        HelperMode::Probe,
        json!({"v": 1, "scenario": "env_dump"}),
        CancelToken::new(),
        |_| {},
    )
    .await
    .expect("env dump succeeds");
    let map: BTreeMap<String, Value> =
        serde_json::from_value(out.result["env"].clone()).expect("env object");
    let keys: Vec<&str> = map.keys().map(String::as_str).collect();
    assert_eq!(keys, vec!["HOME", "PATH", "TMPDIR"]);
    let expected_job_dir = video_tmp_root(&env.app_data).join("job-env");
    assert_eq!(map["HOME"].as_str(), expected_job_dir.join("home").to_str());
    assert_eq!(map["TMPDIR"].as_str(), expected_job_dir.to_str());
    assert_eq!(map["PATH"].as_str(), Some(HELPER_MINIMAL_PATH));
    assert!(!expected_job_dir.exists());
}
