use super::*;

#[test]
fn private_token_file_is_owner_only() {
    let path = std::env::temp_dir().join(format!("exec-qa-test-{}", uuid::Uuid::new_v4()));
    write_private(&path, b"test").unwrap();
    let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
    fs::remove_file(&path).unwrap();
    assert_eq!(mode, 0o600);
}
