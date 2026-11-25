//! Existing document range semantics, shared by the Canvas media surface.
const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;

pub(crate) fn parse_range(value: &str, size: u64) -> Option<(u64, u64)> {
    parse_range_capped(value, size, MAX_RESPONSE_BYTES)
}

pub(crate) fn parse_range_capped(value: &str, size: u64, max_bytes: usize) -> Option<(u64, u64)> {
    let spec = value.strip_prefix("bytes=")?.split(',').next()?.trim();
    let (start, end) = spec.split_once('-')?;

    let (start, end) = if start.is_empty() {
        // `bytes=-500` means the final 500 bytes, which is how a PDF or MP4 reader
        // finds a trailing index or moov atom.
        let count: u64 = end.parse().ok()?;
        if count == 0 || size == 0 {
            return None;
        }
        (size.saturating_sub(count), size - 1)
    } else {
        let start: u64 = start.parse().ok()?;
        let end = if end.is_empty() {
            size.saturating_sub(1)
        } else {
            end.parse::<u64>().ok()?.min(size.saturating_sub(1))
        };
        (start, end)
    };

    (start <= end && start < size && max_bytes > 0).then(|| {
        let capped_end = end.min(start + max_bytes as u64 - 1);
        (start, capped_end)
    })
}
