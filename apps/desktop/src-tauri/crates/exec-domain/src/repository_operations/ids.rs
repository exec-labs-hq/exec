/// Generate a short, human-readable thread ID: "wt-" followed by 5 base-36
/// characters (a-z + 0-9), giving ~60 million unique values. The caller is
/// responsible for checking the store and retrying on the rare collision.
pub(super) fn gen_thread_id() -> String {
    let bytes = uuid::Uuid::new_v4();
    let b = bytes.as_bytes();
    let mut n = u64::from(u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
    const ALPHABET: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut slug = [0u8; 5];
    for ch in slug.iter_mut().rev() {
        *ch = ALPHABET[(n % 36) as usize];
        n /= 36;
    }
    format!("wt-{}", std::str::from_utf8(&slug).unwrap())
}
