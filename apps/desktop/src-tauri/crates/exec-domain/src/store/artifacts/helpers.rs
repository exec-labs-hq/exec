use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use sha2::{Digest, Sha256};

pub fn safe_component(value: &str, fallback: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.') {
                character
            } else {
                '-'
            }
        })
        .take(80)
        .collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        fallback.into()
    } else {
        cleaned
    }
}

pub fn extension_for_media_type(media_type: &str) -> &'static str {
    match media_type {
        "application/json" => "json",
        "text/markdown" => "md",
        "text/html" => "html",
        _ => "txt",
    }
}

pub fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|error| error.to_string())?;
    sha256_reader(&mut file)
}

pub fn sha256_reader(file: &mut File) -> Result<String, String> {
    file.seek(SeekFrom::Start(0))
        .map_err(|error| error.to_string())?;
    let mut digest = Sha256::new();
    let mut buffer = [0_u8; 16 * 1024];
    loop {
        let read = file.read(&mut buffer).map_err(|error| error.to_string())?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
    }
    Ok(format!("{:x}", digest.finalize()))
}

pub fn validate_staging_name(name: &str) -> Result<(), String> {
    let Some(id) = name.strip_suffix(".partial") else {
        return Err("artifact staging identity is invalid".into());
    };
    uuid::Uuid::parse_str(id)
        .map(|_| ())
        .map_err(|_| "artifact staging identity is invalid".into())
}

pub fn sync_directory(parent: &Path) {
    if let Ok(directory) = File::open(parent) {
        let _ = directory.sync_all();
    }
}
