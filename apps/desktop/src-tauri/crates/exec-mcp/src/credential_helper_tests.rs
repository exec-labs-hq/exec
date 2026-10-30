use super::*;
use std::cell::RefCell;

#[derive(Default)]
struct Store(RefCell<Vec<(String, Option<String>)>>);
impl Writer for Store {
    fn write(&self, id: &str, secret: &str) -> Result<(), ()> {
        self.0.borrow_mut().push((id.into(), Some(secret.into())));
        Ok(())
    }
    fn delete(&self, id: &str) -> Result<(), ()> {
        self.0.borrow_mut().push((id.into(), None));
        Ok(())
    }
}

#[test]
fn only_exact_private_operations_with_a_public_connection_id_are_accepted() {
    let args = |values: &[&str]| values.iter().map(OsString::from).collect::<Vec<_>>();
    assert_eq!(parse(&args(&[])).unwrap(), None);
    assert_eq!(parse(&args(&["--connection", "mcp_1"])).unwrap(), None);
    assert_eq!(
        parse(&args(&["--credential-write", "mcp_1"])).unwrap(),
        Some(Operation::Write("mcp_1".into()))
    );
    assert_eq!(
        parse(&args(&["--credential-delete", "mcp_1"])).unwrap(),
        Some(Operation::Delete("mcp_1".into()))
    );
    for values in [
        vec!["--credential-write"],
        vec!["--credential-write", "bad id"],
        vec!["--credential-write", "mcp_1", "secret"],
        vec!["--connection", "mcp_1", "--credential-delete"],
        vec!["--credential-delete", "mcp_1", "--read-only"],
    ] {
        assert!(parse(&args(&values)).is_err());
    }
}

#[test]
fn credential_write_reads_only_a_bounded_private_pipe() {
    let store = Store::default();
    execute(
        Operation::Write("mcp_1".into()),
        b"private-secret".as_slice(),
        &store,
    )
    .unwrap();
    assert_eq!(
        &*store.0.borrow(),
        &[("mcp_1".into(), Some("private-secret".into()))]
    );
    for value in [vec![], vec![b'x'; 257], b"secret\n".to_vec(), vec![0xff]] {
        let store = Store::default();
        assert!(execute(Operation::Write("mcp_1".into()), value.as_slice(), &store).is_err());
        assert!(store.0.borrow().is_empty());
    }
    let store = Store::default();
    execute(
        Operation::Write("mcp_1".into()),
        vec![b'x'; 256].as_slice(),
        &store,
    )
    .unwrap();
}

#[test]
fn credential_delete_never_reads_stdin_or_returns_a_secret() {
    struct NoInput;
    impl Read for NoInput {
        fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
            panic!("delete must not wait for stdin")
        }
    }
    let store = Store::default();
    execute(Operation::Delete("mcp_1".into()), NoInput, &store).unwrap();
    assert_eq!(&*store.0.borrow(), &[("mcp_1".into(), None)]);
}
