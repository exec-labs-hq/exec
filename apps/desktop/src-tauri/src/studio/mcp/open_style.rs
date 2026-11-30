//! The person's style for a canvas or video, handed to the agent in the result of opening it.
//!
//! A canvas is worked through tools, so the agent never reads its folder directly. The style rides
//! in the open result instead, bounded to `MAX_STYLE_BYTES` without disclosing on-disk filenames.
use exec_domain::fs::{read_bounded_style_instructions, BoundedStyleRead, MAX_STYLE_BYTES};

use crate::studio::authority::Grant;
use crate::studio::files::{self, Root};

const SHORTENED_SUFFIX: &str = "\n[Style shortened.]";
const STYLE_READ_PREFIX_CAP: usize = MAX_STYLE_BYTES * 8;

/// The style text for `slug`, or `None` when there is none or it cannot be read. Opening never fails over it.
pub(super) fn read(grant: &Grant, root: Root, slug: &str) -> Option<String> {
    if root.is_draft() {
        return None;
    }
    let folder = files::project(grant, root, slug).ok()?;
    let style = match read_bounded_style_instructions(&folder, STYLE_READ_PREFIX_CAP) {
        Ok(Some(style)) => style,
        Ok(None) => return None,
        Err(error) => {
            tracing::warn!(
                target: "studio-style",
                code = %error.code,
                "style could not be read while opening"
            );
            return None;
        }
    };
    (!style.content.is_empty()).then(|| bounded_read(style))
}

fn bounded_read(read: BoundedStyleRead) -> String {
    if read.truncated && read.content.len() <= MAX_STYLE_BYTES {
        shorten(read.content)
    } else {
        bounded(read.content, "")
    }
}

/// A hand-edited file can exceed what a save allows. Keep the total within `MAX_STYLE_BYTES`.
pub(super) fn bounded(content: String, _folder: &str) -> String {
    if content.len() <= MAX_STYLE_BYTES {
        return content;
    }
    shorten(content)
}

fn shorten(mut content: String) -> String {
    let limit = MAX_STYLE_BYTES - SHORTENED_SUFFIX.len();
    let mut end = content.len().min(limit);
    while !content.is_char_boundary(end) {
        end -= 1;
    }
    content.truncate(end);
    if content.ends_with('\r') {
        content.pop();
    }
    content.push_str(SHORTENED_SUFFIX);
    content
}
#[cfg(test)]
#[path = "open_style_tests.rs"]
mod tests;
