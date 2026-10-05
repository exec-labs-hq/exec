//! Streaming text outputs and preserving binary attachments for session forks.

use super::*;

pub(super) fn artifact_output(
    src: &Sources,
    user_id: &str,
    artifact_id: &str,
    out: &mut impl Write,
) -> Result<(), ServiceError> {
    let identity = src
        .store
        .artifact_for_range_read(user_id, artifact_id)
        .map_err(|_| failure())?
        .ok_or_else(failure)?;
    let media = identity.media_type.as_str();
    if !media.starts_with("text/")
        && !matches!(
            media,
            "application/json" | "application/x-ndjson" | "application/xml"
        )
    {
        let extension = match media {
            "image/png" => "png",
            "image/jpeg" => "jpg",
            "image/webp" => "webp",
            "image/gif" => "gif",
            "application/pdf" => "pdf",
            _ => "bin",
        };
        let path = write_snapshot_with_extension(src.output_dir, extension, |file| {
            let mut offset = 0;
            while offset < identity.byte_count {
                let bytes = src
                    .artifacts
                    .read_owned_range(
                        &identity.conversation_id,
                        &identity.storage_path,
                        offset,
                        CHUNK.min(identity.byte_count - offset),
                    )
                    .map_err(|_| failure())?;
                if bytes.is_empty() {
                    return Err(failure());
                }
                offset += bytes.len() as u64;
                file.write_all(&bytes).map_err(|_| failure())?;
            }
            Ok(())
        })?;
        writeln!(
            out,
            "Attachment media type: {media}\nAttachment file: {}\n",
            path.display()
        )
        .map_err(|_| failure())?;
        return Ok(());
    }
    // First determine a fence that cannot collide with the output, then stream
    // the exact bytes. Memory stays bounded even for very large tool outputs.
    let mut longest = 2;
    let mut run = 0;
    for pass in 0..2 {
        if pass == 1 {
            writeln!(out, "{}text", "`".repeat(longest + 1)).map_err(|_| failure())?;
        }
        let mut offset = 0;
        while offset < identity.byte_count {
            let bytes = src
                .artifacts
                .read_owned_range(
                    &identity.conversation_id,
                    &identity.storage_path,
                    offset,
                    CHUNK.min(identity.byte_count - offset),
                )
                .map_err(|_| failure())?;
            if bytes.is_empty() {
                return Err(failure());
            }
            offset += bytes.len() as u64;
            if pass == 0 {
                for byte in bytes {
                    run = if byte == b'`' { run + 1 } else { 0 };
                    longest = longest.max(run);
                }
            } else {
                out.write_all(&bytes).map_err(|_| failure())?;
            }
        }
    }
    writeln!(out, "\n{}\n", "`".repeat(longest + 1)).map_err(|_| failure())
}
