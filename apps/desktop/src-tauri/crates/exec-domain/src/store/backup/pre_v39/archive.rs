use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use super::super::recovery::sync_parent_directory;
use super::partial_path;

const BLOCK_SIZE: usize = 512;

pub(super) fn create(destination: &Path, worktree_roots: &[PathBuf]) -> Result<(), String> {
    if destination.exists() {
        return validate(destination);
    }
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let staging = partial_path(destination, "tar");
    let _ = fs::remove_file(&staging);
    let result = (|| {
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&staging)
            .map_err(|error| error.to_string())?;
        let mut writer = TarWriter::new(file);
        writer.append_file("manifest.txt", manifest(worktree_roots).as_bytes())?;
        for (index, root) in worktree_roots.iter().enumerate() {
            let exec_root = root.join(".exec");
            if !exec_root.exists() {
                continue;
            }
            let metadata = fs::symlink_metadata(&exec_root).map_err(io_error)?;
            if !metadata.is_dir() || metadata.file_type().is_symlink() {
                return Err("migration backup found an unsafe .exec root".into());
            }
            writer.append_path(&exec_root, &format!("worktrees/{index}/.exec"))?;
        }
        writer.finish()?;
        writer.into_inner().sync_all().map_err(io_error)
    })();
    match result {
        Ok(()) => {
            if let Err(error) = validate(&staging) {
                let _ = fs::remove_file(&staging);
                return Err(error);
            }
            fs::rename(&staging, destination).map_err(io_error)?;
            sync_parent_directory(destination.parent());
            Ok(())
        }
        Err(error) => {
            let _ = fs::remove_file(&staging);
            Err(error)
        }
    }
}

fn manifest(worktree_roots: &[PathBuf]) -> String {
    worktree_roots
        .iter()
        .enumerate()
        .map(|(index, path)| format!("worktrees/{index}\t{}\n", path.display()))
        .collect()
}

fn validate(path: &Path) -> Result<(), String> {
    let mut file = File::open(path).map_err(io_error)?;
    let mut header = [0_u8; BLOCK_SIZE];
    loop {
        file.read_exact(&mut header).map_err(io_error)?;
        if header.iter().all(|byte| *byte == 0) {
            let mut final_block = [0_u8; BLOCK_SIZE];
            file.read_exact(&mut final_block).map_err(io_error)?;
            if final_block.iter().all(|byte| *byte == 0) {
                return Ok(());
            }
            return Err("migration backup archive is malformed".into());
        }
        if header[0] == 0 || checksum(&header) != parse_octal(&header[148..156])? {
            return Err("migration backup archive is malformed".into());
        }
        let size = parse_octal(&header[124..136])?;
        let padded = size.div_ceil(BLOCK_SIZE as u64) * BLOCK_SIZE as u64;
        io::copy(&mut Read::by_ref(&mut file).take(padded), &mut io::sink()).map_err(io_error)?;
    }
}

struct TarWriter<W> {
    inner: W,
}

impl<W: Write> TarWriter<W> {
    fn new(inner: W) -> Self {
        Self { inner }
    }

    fn append_path(&mut self, path: &Path, archive_path: &str) -> Result<(), String> {
        let metadata = fs::symlink_metadata(path).map_err(io_error)?;
        if metadata.file_type().is_symlink() {
            let target = fs::read_link(path).map_err(io_error)?;
            return self.append_header(archive_path, 0, b'2', Some(&target));
        }
        if metadata.is_dir() {
            self.append_header(archive_path, 0, b'5', None)?;
            let mut entries = fs::read_dir(path)
                .map_err(io_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(io_error)?;
            entries.sort_by_key(|entry| entry.file_name());
            for entry in entries {
                let name = entry
                    .file_name()
                    .into_string()
                    .map_err(|_| "migration backup found a non-Unicode path")?;
                self.append_path(&entry.path(), &format!("{archive_path}/{name}"))?;
            }
            return Ok(());
        }
        if !metadata.is_file() {
            return Err("migration backup found an unsupported filesystem entry".into());
        }
        self.append_header(archive_path, metadata.len(), b'0', None)?;
        let mut source = File::open(path).map_err(io_error)?;
        io::copy(&mut source, &mut self.inner).map_err(io_error)?;
        self.pad(metadata.len())
    }

    fn append_file(&mut self, archive_path: &str, contents: &[u8]) -> Result<(), String> {
        self.append_header(archive_path, contents.len() as u64, b'0', None)?;
        self.inner.write_all(contents).map_err(io_error)?;
        self.pad(contents.len() as u64)
    }

    fn append_header(
        &mut self,
        archive_path: &str,
        size: u64,
        kind: u8,
        link_target: Option<&Path>,
    ) -> Result<(), String> {
        let mut header = [0_u8; BLOCK_SIZE];
        put_bytes(&mut header[0..100], archive_path.as_bytes())?;
        put_octal(&mut header[100..108], 0o644)?;
        put_octal(&mut header[108..116], 0)?;
        put_octal(&mut header[116..124], 0)?;
        put_octal(&mut header[124..136], size)?;
        put_octal(&mut header[136..148], 0)?;
        header[148..156].fill(b' ');
        header[156] = kind;
        if let Some(target) = link_target {
            put_bytes(
                &mut header[157..257],
                target
                    .to_str()
                    .ok_or("migration backup found a non-Unicode link target")?
                    .as_bytes(),
            )?;
        }
        header[257..263].copy_from_slice(b"ustar\0");
        header[263..265].copy_from_slice(b"00");
        let header_checksum = checksum(&header);
        put_octal(&mut header[148..156], header_checksum)?;
        self.inner.write_all(&header).map_err(io_error)
    }

    fn pad(&mut self, size: u64) -> Result<(), String> {
        let padding = (BLOCK_SIZE as u64 - size % BLOCK_SIZE as u64) % BLOCK_SIZE as u64;
        if padding != 0 {
            self.inner
                .write_all(&vec![0; padding as usize])
                .map_err(io_error)?;
        }
        Ok(())
    }

    fn finish(&mut self) -> Result<(), String> {
        self.inner.write_all(&[0; BLOCK_SIZE * 2]).map_err(io_error)
    }

    fn into_inner(self) -> W {
        self.inner
    }
}

fn put_bytes(destination: &mut [u8], source: &[u8]) -> Result<(), String> {
    if source.len() >= destination.len() || source.contains(&0) {
        return Err("migration backup archive path is unsupported".into());
    }
    destination[..source.len()].copy_from_slice(source);
    Ok(())
}

fn put_octal(destination: &mut [u8], value: u64) -> Result<(), String> {
    let encoded = format!("{:0width$o}", value, width = destination.len() - 1);
    if encoded.len() >= destination.len() {
        return Err("migration backup archive value is too large".into());
    }
    destination.fill(0);
    destination[..encoded.len()].copy_from_slice(encoded.as_bytes());
    Ok(())
}

fn parse_octal(value: &[u8]) -> Result<u64, String> {
    let end = value
        .iter()
        .position(|byte| *byte == 0)
        .unwrap_or(value.len());
    let encoded =
        std::str::from_utf8(&value[..end]).map_err(|_| "migration backup archive is malformed")?;
    let encoded = encoded.trim();
    if encoded.is_empty() {
        return Ok(0);
    }
    u64::from_str_radix(encoded, 8).map_err(|_| "migration backup archive is malformed".into())
}

fn checksum(header: &[u8; BLOCK_SIZE]) -> u64 {
    header
        .iter()
        .enumerate()
        .map(|(index, byte)| {
            if (148..156).contains(&index) {
                b' '
            } else {
                *byte
            }
        })
        .map(u64::from)
        .sum()
}

fn io_error(error: io::Error) -> String {
    error.to_string()
}
