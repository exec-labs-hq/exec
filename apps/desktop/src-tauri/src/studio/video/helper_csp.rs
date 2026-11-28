//! Quote-aware `<meta http-equiv="Content-Security-Policy">` stripper and strict `execmedia:` CSP injector.

const STRICT_EXECMEDIA_CSP_META: &str = concat!(
    r#"<meta http-equiv="Content-Security-Policy" content=""#,
    "default-src 'none'; ",
    "script-src 'unsafe-inline' 'self' execmedia:; ",
    "style-src 'unsafe-inline' 'self' execmedia:; ",
    "img-src 'self' data: blob: execmedia:; ",
    "media-src 'self' blob: execmedia:; ",
    "font-src 'self' data: execmedia:; ",
    "connect-src 'none'; ",
    "worker-src 'none'; ",
    "frame-src 'none'; ",
    "child-src 'none'; ",
    "object-src 'none'; ",
    "base-uri 'none'; ",
    "form-action 'none'",
    r#"">"#,
);

const MOTION3D_EXECMEDIA_CSP_META: &str = concat!(
    r#"<meta http-equiv="Content-Security-Policy" content=""#,
    "default-src 'none'; ",
    "script-src 'unsafe-inline' 'self' execmedia:; ",
    "style-src 'unsafe-inline' 'self' execmedia:; ",
    "img-src 'self' data: blob: execmedia:; ",
    "media-src 'self' blob: execmedia:; ",
    "font-src 'self' data: execmedia:; ",
    "connect-src 'self' execmedia:; ",
    "worker-src 'none'; ",
    "frame-src 'self' execmedia:; ",
    "child-src 'none'; ",
    "object-src 'none'; ",
    "base-uri 'none'; ",
    "form-action 'none'",
    r#"">"#,
);

fn find_tag_end(bytes: &[u8], start: usize) -> usize {
    let mut idx = start;
    let mut quote: Option<u8> = None;
    while idx < bytes.len() {
        let b = bytes[idx];
        match quote {
            Some(q) if b == q => quote = None,
            Some(_) => {}
            None if b == b'"' || b == b'\'' => quote = Some(b),
            None if b == b'>' => return idx + 1,
            None => {}
        }
        idx += 1;
    }
    bytes.len()
}

fn is_csp_meta_tag(tag: &str) -> bool {
    let bytes = tag.as_bytes();
    let mut i = 5;
    while i < bytes.len() {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] == b'>' {
            break;
        }
        let name_start = i;
        while i < bytes.len()
            && !bytes[i].is_ascii_whitespace()
            && !matches!(bytes[i], b'=' | b'>' | b'/')
        {
            i += 1;
        }
        let name = &tag[name_start..i];
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let value = if i < bytes.len() && bytes[i] == b'=' {
            i += 1;
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < bytes.len() && (bytes[i] == b'"' || bytes[i] == b'\'') {
                let q = bytes[i];
                i += 1;
                let v_start = i;
                while i < bytes.len() && bytes[i] != q {
                    i += 1;
                }
                let v = &tag[v_start..i];
                if i < bytes.len() {
                    i += 1;
                }
                v
            } else {
                let v_start = i;
                while i < bytes.len()
                    && !bytes[i].is_ascii_whitespace()
                    && !matches!(bytes[i], b'>' | b'/')
                {
                    i += 1;
                }
                &tag[v_start..i]
            }
        } else {
            ""
        };
        if name.eq_ignore_ascii_case("http-equiv")
            && value.trim().eq_ignore_ascii_case("content-security-policy")
        {
            return true;
        }
    }
    false
}

fn strip_existing_csp_meta_tags(html: &str) -> String {
    let bytes = html.as_bytes();
    let mut out = String::with_capacity(html.len());
    let mut cursor = 0;
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'<'
            && i + 5 < bytes.len()
            && html[i + 1..i + 5].eq_ignore_ascii_case("meta")
            && (bytes[i + 5].is_ascii_whitespace() || matches!(bytes[i + 5], b'/' | b'>'))
        {
            let end = find_tag_end(bytes, i + 5);
            if is_csp_meta_tag(&html[i..end]) {
                out.push_str(&html[cursor..i]);
                cursor = end;
            }
            i = end;
            continue;
        }
        i += 1;
    }
    out.push_str(&html[cursor..]);
    out
}

fn find_opening_tag_close(html: &str, tag_name: &str) -> Option<usize> {
    let bytes = html.as_bytes();
    let n = tag_name.len();
    let mut i = 0;
    while i + 1 + n < bytes.len() {
        if bytes[i] == b'<'
            && html
                .get(i + 1..i + 1 + n)
                .is_some_and(|s| s.eq_ignore_ascii_case(tag_name))
            && (bytes[i + 1 + n].is_ascii_whitespace() || bytes[i + 1 + n] == b'>')
        {
            return Some(find_tag_end(bytes, i + 1 + n));
        }
        i += 1;
    }
    None
}

pub(in crate::studio::video) fn inject_execmedia_csp(html: &str, needs_motion3d: bool) -> String {
    let cleaned = strip_existing_csp_meta_tags(html);
    let meta = if needs_motion3d {
        MOTION3D_EXECMEDIA_CSP_META
    } else {
        STRICT_EXECMEDIA_CSP_META
    };
    if let Some(split) = find_opening_tag_close(&cleaned, "head") {
        format!("{}{meta}{}", &cleaned[..split], &cleaned[split..])
    } else if let Some(split) = find_opening_tag_close(&cleaned, "html") {
        format!(
            "{}<head>{meta}</head>{}",
            &cleaned[..split],
            &cleaned[split..]
        )
    } else {
        format!("{meta}{cleaned}")
    }
}
