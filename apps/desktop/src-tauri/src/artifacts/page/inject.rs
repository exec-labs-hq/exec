//! Inserts Exec's theme `<script>` into an artifact's HTML at serve time.
//!
//! It must run before any artifact script or style, so it goes first inside `<head>`. HTML is
//! scanned, not parsed: comments are skipped and quoted attribute values may contain `>`.
//! The inserted tag is built from a fixed value, never from artifact data.

/// Byte offset just past the `>` of the tag that starts at `start`, honoring quoted attribute values.
fn tag_end(html: &str, start: usize) -> Option<usize> {
    let mut quote = None;
    for (offset, byte) in html.as_bytes()[start..].iter().enumerate() {
        match (quote, *byte) {
            (None, b'"' | b'\'') => quote = Some(*byte),
            (Some(open), b) if b == open => quote = None,
            (None, b'>') => return Some(start + offset + 1),
            _ => {}
        }
    }
    None
}

/// Byte offset just past the `>` of the first start tag named `name`.
/// Comments, other tags' attribute values, and `<script>`/`<style>` bodies are skipped.
fn start_tag_end(html: &str, name: &str) -> Option<usize> {
    let bytes = html.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'<' {
            i += 1;
            continue;
        }
        if html[i..].starts_with("<!--") {
            i = html[i + 4..]
                .find("-->")
                .map_or(bytes.len(), |end| i + 4 + end + 3);
            continue;
        }
        if !bytes.get(i + 1).is_some_and(u8::is_ascii_alphabetic) {
            i += 1;
            continue;
        }
        let end = tag_end(html, i)?;
        let tag_name: String = html[i + 1..end]
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | ':'))
            .collect();
        if tag_name.eq_ignore_ascii_case(name) {
            return Some(end);
        }
        i = end;
        if ["script", "style"]
            .iter()
            .any(|raw| tag_name.eq_ignore_ascii_case(raw))
        {
            let closing = format!("</{}", tag_name.to_ascii_lowercase());
            // Scan the original bytes once. Copying/lowercasing each remaining suffix
            // makes a valid page with many small raw-text tags quadratic.
            i = bytes[i..]
                .windows(closing.len())
                .enumerate()
                .find(|(at, candidate)| {
                    candidate.eq_ignore_ascii_case(closing.as_bytes())
                        && bytes.get(i + at + closing.len()).is_some_and(|next| {
                            next.is_ascii_whitespace() || matches!(next, b'>' | b'/')
                        })
                })
                .map(|(at, _)| at)
                .map_or(bytes.len(), |at| i + at);
        }
    }
    None
}

/// Returns `html` with `tag` as early in `<head>` as possible.
pub(super) fn inject_head(html: &str, tag: &str) -> String {
    if let Some(at) = start_tag_end(html, "head") {
        return format!("{}{tag}{}", &html[..at], &html[at..]);
    }
    if let Some(at) = start_tag_end(html, "html") {
        return format!("{}<head>{tag}</head>{}", &html[..at], &html[at..]);
    }
    // A fragment, optionally after a doctype: keep the doctype first so the page stays in standards mode.
    let at = html
        .trim_start()
        .starts_with("<!")
        .then(|| html.find('>').map(|end| end + 1))
        .flatten()
        .unwrap_or(0);
    format!("{}{tag}{}", &html[..at], &html[at..])
}

#[cfg(test)]
mod tests {
    use super::inject_head;

    const TAG: &str = "<script src=\"b\"></script>";

    #[test]
    fn goes_first_inside_head_even_with_attributes_and_case() {
        let out = inject_head(
            "<!doctype html><HTML><HEAD lang=\"en\"><title>x</title></HEAD>",
            TAG,
        );
        assert!(out.contains(&format!("<HEAD lang=\"en\">{TAG}<title>")));
    }

    #[test]
    fn ignores_head_inside_comments_and_quoted_attributes() {
        let html = "<!-- <head> --><html data-x=\"<head>\"><head><meta></head>";
        let out = inject_head(html, TAG);
        assert!(out.contains(&format!("<head>{TAG}<meta>")));
        assert!(out.starts_with("<!-- <head> -->"));
    }

    #[test]
    fn does_not_mistake_header_for_head() {
        let out = inject_head("<html><body><header>h</header></body></html>", TAG);
        assert!(out.contains(&format!("<html><head>{TAG}</head><body><header>")));
    }

    #[test]
    fn fragments_keep_the_doctype_first() {
        assert_eq!(
            inject_head("<!doctype html><p>hi</p>", TAG),
            format!("<!doctype html>{TAG}<p>hi</p>")
        );
        assert_eq!(inject_head("<p>hi</p>", TAG), format!("{TAG}<p>hi</p>"));
    }

    #[test]
    fn ignores_head_text_inside_script_and_style_bodies() {
        let html =
            "<html><script>var h='<head>';</script><style>/* <head> */</style><head><meta></head>";
        let out = inject_head(html, TAG);
        assert!(out.contains(&format!("<head>{TAG}<meta>")));
        assert_eq!(out.matches(TAG).count(), 1);
    }

    #[test]
    fn raw_text_closing_prefix_is_not_a_real_script_end() {
        let html = "<html><script>var x = '</script-not-end><head>';</script><head><title>x</title></head>";
        let output = inject_head(html, TAG);
        assert!(output.contains("</script><head><script src=\"b\"></script><title>"));
    }

    #[test]
    fn many_raw_text_elements_remain_within_the_page_load_budget() {
        let html = "<script></script><style></style>".repeat(65_000);
        let started = std::time::Instant::now();
        let output = inject_head(&html, TAG);
        assert!(output.starts_with(TAG));
        // This takes about 0.1s unloaded. A quadratic scan over this input takes minutes, so the
        // limit only has to separate those two, and it tolerates a machine running other work.
        assert!(
            started.elapsed() < std::time::Duration::from_secs(20),
            "theme injection is no longer linear in the number of raw text elements"
        );
    }

    #[test]
    fn script_tag_in_content_cannot_break_the_insertion_point() {
        let out = inject_head("<head></head><body><script>var s='</script>'</script>", TAG);
        assert!(out.starts_with(&format!("<head>{TAG}")));
    }
}
