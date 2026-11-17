use super::*;
use serde_json::{json, Value};
use std::{fs, os::unix::fs::PermissionsExt, path::PathBuf};

fn fixture() -> (tempfile::TempDir, BTreeMap<String, String>, PathBuf) {
    let root = tempfile::Builder::new()
        .prefix("exec-hermes-test-")
        .tempdir_in("/tmp")
        .unwrap();
    let home = root.path().join("home");
    fs::create_dir(&home).unwrap();
    let program = root.path().join("hermes");
    fs::write(&program, r##"#!/usr/bin/python3
import sys,os,json,pathlib
root=pathlib.Path(os.environ['HERMES_HOME']);file=root/'config.yaml'
if sys.argv[1:3]==['config','path']:
 print(str(pathlib.Path(os.environ.get('TEST_EFFECTIVE_HOME',str(root)))/'config.yaml'));sys.exit(0)
text=file.read_text();comments=''.join(line+'\n' for line in text.splitlines() if line.startswith('#'))
data=json.loads('\n'.join(line for line in text.splitlines() if not line.startswith('#')))
assert str(root)!=os.environ['TEST_ORIGINAL_HOME']
with open(os.environ['TEST_CALLS'],'a') as log:log.write(json.dumps({'args':sys.argv[1:],'home':str(root),'token':'EXEC_MCP_TOKEN' in os.environ})+'\n')
mode=os.environ.get('TEST_MODE','')
if mode=='overflow':print('x'*66000);sys.exit(0)
if mode=='bad-get':print('unrecognized getter',file=sys.stderr);sys.exit(2)
assert sys.argv[1]=='config'
if sys.argv[2]=='get':
 entry=data.get('mcp_servers',{}).get('exec-native')
 if entry is None:
  print('Config key not set: mcp_servers.exec-native',file=sys.stderr);sys.exit(2 if mode=='wrong-exit' else 1)
 print(json.dumps(entry).replace('${EXEC_MCP_SOCKET}',os.environ.get('EXEC_MCP_SOCKET','${EXEC_MCP_SOCKET}')))
elif sys.argv[2]=='set':
 data.setdefault('mcp_servers',{})['exec-native']=json.loads(sys.argv[4])
 file.write_text(comments+json.dumps(data))
 if mode=='wrong':file.write_text('{}')
 if mode=='concurrent':pathlib.Path(os.environ['TEST_ORIGINAL_HOME'],'config.yaml').write_text('concurrent user edit')
 if mode=='chmod':pathlib.Path(os.environ['TEST_ORIGINAL_HOME'],'config.yaml').chmod(0o400)
else:sys.exit(3)
"##).unwrap();
    fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();
    let env = BTreeMap::from([
        ("EXEC_MCP_TOKEN".into(), "must-not-forward".into()),
        ("HERMES_HOME".into(), home.to_str().unwrap().into()),
        ("TEST_ORIGINAL_HOME".into(), home.to_str().unwrap().into()),
        (
            "TEST_CALLS".into(),
            root.path().join("calls.jsonl").to_str().unwrap().into(),
        ),
    ]);
    (root, env, program)
}

#[test]
fn hermes_registers_private_copy_preserving_original_servers_and_permissions() {
    let (_root, env, program) = fixture();
    let file = Path::new(&env["HERMES_HOME"]).join("config.yaml");
    fs::write(
        &file,
        format!(
            "# keep this comment\n{}",
            json!({"model":"keep","mcp_servers":{"other":{"command":"keep"}}})
        ),
    )
    .unwrap();
    fs::set_permissions(&file, fs::Permissions::from_mode(0o640)).unwrap();
    prepare_with_environment(&program, Path::new("/bin/true"), Some("/tmp/socket"), &env).unwrap();
    let text = fs::read_to_string(&file).unwrap();
    assert!(text.starts_with("# keep this comment\n"));
    let data: Value = serde_json::from_str(
        text.lines()
            .filter(|line| !line.starts_with('#'))
            .collect::<Vec<_>>()
            .join("\n")
            .as_str(),
    )
    .unwrap();
    assert_eq!(data["model"], "keep");
    assert_eq!(data["mcp_servers"]["other"]["command"], "keep");
    assert_eq!(
        data["mcp_servers"]["exec-native"],
        json!({"command":"/bin/true","args":[],"env":{"EXEC_MCP_SOCKET":"${EXEC_MCP_SOCKET}"}})
    );
    assert_eq!(
        fs::metadata(&file).unwrap().permissions().mode() & 0o777,
        0o640
    );
}

fn native() -> Value {
    json!({"command":"/bin/true","args":[],"env":{"EXEC_MCP_SOCKET":"${EXEC_MCP_SOCKET}"}})
}

#[test]
fn hermes_existing_exact_entry_is_not_rewritten_and_collision_is_preserved() {
    for entry in [native(), json!({"command":"unrelated"})] {
        let (_root, env, program) = fixture();
        let file = Path::new(&env["HERMES_HOME"]).join("config.yaml");
        let bytes = json!({"mcp_servers":{"exec-native":entry}}).to_string();
        fs::write(&file, &bytes).unwrap();
        let result =
            prepare_with_environment(&program, Path::new("/bin/true"), Some("/tmp/socket"), &env);
        assert_eq!(result.is_ok(), entry == native());
        assert_eq!(fs::read_to_string(file).unwrap(), bytes);
        let calls = fs::read_to_string(&env["TEST_CALLS"]).unwrap();
        assert!(!calls.contains("\"set\""));
        assert!(!calls.contains("\"token\": true"));
    }
}

#[test]
fn hermes_refuses_malformed_oversized_and_symlink_originals_without_rewriting() {
    use std::os::unix::fs::symlink;
    for mode in ["malformed", "oversized", "symlink"] {
        let (root, env, program) = fixture();
        let file = Path::new(&env["HERMES_HOME"]).join("config.yaml");
        let outside = root.path().join("outside");
        fs::write(&outside, b"{}").unwrap();
        match mode {
            "malformed" => fs::write(&file, b"{bad json").unwrap(),
            "oversized" => fs::write(&file, vec![b' '; MAX_BYTES as usize + 1]).unwrap(),
            _ => symlink(&outside, &file).unwrap(),
        }
        let before = fs::read(&file).unwrap();
        assert!(prepare_with_environment(&program, Path::new("/bin/true"), None, &env).is_err());
        assert_eq!(fs::read(&file).unwrap(), before);
        assert_eq!(fs::read(&outside).unwrap(), b"{}");
    }
}

#[test]
fn hermes_refuses_wrong_setter_unknown_getter_and_unbounded_output() {
    for mode in ["wrong", "bad-get", "wrong-exit", "overflow"] {
        let (_root, mut env, program) = fixture();
        env.insert("TEST_MODE".into(), mode.into());
        let file = Path::new(&env["HERMES_HOME"]).join("config.yaml");
        fs::write(&file, b"{}").unwrap();
        assert!(prepare_with_environment(&program, Path::new("/bin/true"), None, &env).is_err());
        assert_eq!(fs::read(&file).unwrap(), b"{}");
    }
}

#[test]
fn hermes_preserves_a_concurrent_original_change_and_cleans_temporary_files() {
    for mode in ["concurrent", "chmod"] {
        let (_root, mut env, program) = fixture();
        env.insert("TEST_MODE".into(), mode.into());
        let home = Path::new(&env["HERMES_HOME"]);
        fs::write(home.join("config.yaml"), b"{}").unwrap();
        assert!(prepare_with_environment(&program, Path::new("/bin/true"), None, &env).is_err());
        let file = home.join("config.yaml");
        if mode == "concurrent" {
            assert_eq!(fs::read(&file).unwrap(), b"concurrent user edit");
        } else {
            assert_eq!(fs::read(&file).unwrap(), b"{}");
            assert_eq!(
                fs::metadata(&file).unwrap().permissions().mode() & 0o777,
                0o400
            );
        }
        assert_eq!(fs::read_dir(home).unwrap().count(), 1);
    }
}

#[test]
fn hermes_creates_missing_configuration_only_inside_an_existing_home() {
    let (_root, env, program) = fixture();
    prepare_with_environment(&program, Path::new("/bin/true"), None, &env).unwrap();
    let file = Path::new(&env["HERMES_HOME"]).join("config.yaml");
    assert_eq!(
        fs::metadata(file).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert!(
        prepare_with_environment(Path::new("relative"), Path::new("/bin/true"), None, &env)
            .is_err()
    );
    assert!(prepare_with_environment(&program, Path::new("relative"), None, &env).is_err());
    assert!(
        prepare_with_environment(&program, Path::new("/bin/true"), Some("relative"), &env).is_err()
    );
}

#[test]
fn hermes_directory_lock_wait_is_bounded() {
    let (_root, env, program) = fixture();
    let directory = Directory::open_worktree(Path::new(&env["HERMES_HOME"])).unwrap();
    directory.try_lock().unwrap();
    let start = std::time::Instant::now();
    assert!(prepare_with_environment(&program, Path::new("/bin/true"), None, &env).is_err());
    assert!(start.elapsed() < Duration::from_secs(2));
}

#[test]
fn hermes_private_helpers_share_only_installed_dependencies_for_root_and_profile() {
    for profile in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        fs::create_dir_all(data.join("installs")).unwrap();
        for name in ["config.yaml", ".env", "auth.json", "sessions"] {
            fs::write(data.join(name), b"never link").unwrap();
        }
        let home = if profile {
            data.join("profiles/person")
        } else {
            data.clone()
        };
        fs::create_dir_all(&home).unwrap();
        let private = root.path().join("private");
        fs::create_dir(&private).unwrap();
        share_runtime(&home, &private, &BTreeMap::new()).unwrap();
        assert_eq!(
            fs::read_link(private.join("installs")).unwrap(),
            data.join("installs").canonicalize().unwrap()
        );
        assert_eq!(fs::read_dir(&private).unwrap().count(), 1);
        for name in ["config.yaml", ".env", "auth.json", "sessions"] {
            assert!(!private.join(name).exists());
        }
    }
}

#[test]
fn hermes_registers_selected_effective_profile_instead_of_literal_base_home() {
    let (_root, mut env, program) = fixture();
    let base = PathBuf::from(&env["HERMES_HOME"]);
    let profile = base.join("profiles/work");
    fs::create_dir_all(&profile).unwrap();
    fs::write(base.join("config.yaml"), b"{\"model\":\"base\"}").unwrap();
    fs::write(profile.join("config.yaml"), b"{\"model\":\"profile\"}").unwrap();
    env.insert(
        "TEST_EFFECTIVE_HOME".into(),
        profile.to_str().unwrap().into(),
    );
    prepare_with_environment(&program, Path::new("/bin/true"), None, &env).unwrap();
    assert_eq!(
        fs::read(base.join("config.yaml")).unwrap(),
        b"{\"model\":\"base\"}"
    );
    let data: Value =
        serde_json::from_slice(&fs::read(profile.join("config.yaml")).unwrap()).unwrap();
    assert_eq!(data["model"], "profile");
    assert_eq!(data["mcp_servers"]["exec-native"], native());
}
