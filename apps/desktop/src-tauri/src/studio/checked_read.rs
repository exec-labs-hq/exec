//! Positional reads stay within the exact admitted size, including one growth byte.
use std::fs::File;
use std::io;

use exec_domain::reliability::ServiceError;

use super::host::errors;

pub(crate) fn read(file: &File, admitted: u64) -> Result<Vec<u8>, ServiceError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::FileExt;
        read_with(admitted, |buffer, offset| file.read_at(buffer, offset))
    }
    #[cfg(not(unix))]
    {
        let _ = (file, admitted);
        Err(errors::unavailable())
    }
}

fn read_with<F>(admitted: u64, mut read_at: F) -> Result<Vec<u8>, ServiceError>
where
    F: FnMut(&mut [u8], u64) -> io::Result<usize>,
{
    let expected = usize::try_from(admitted).map_err(|_| errors::too_large())?;
    let maximum = expected.checked_add(1).ok_or_else(errors::too_large)?;
    let mut result = Vec::with_capacity(maximum);
    let mut buffer = [0_u8; 64 * 1024];
    let mut interrupted = 0_u8;
    while result.len() < maximum {
        let remaining = (maximum - result.len()).min(buffer.len());
        let count = match read_at(&mut buffer[..remaining], result.len() as u64) {
            Ok(count) if count <= remaining => count,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {
                interrupted += 1;
                if interrupted >= 8 {
                    return Err(errors::invalid());
                }
                continue;
            }
            _ => return Err(errors::invalid()),
        };
        if count == 0 {
            break;
        }
        interrupted = 0;
        result.extend_from_slice(&buffer[..count]);
    }
    if result.len() != expected {
        return Err(errors::invalid());
    }
    Ok(result)
}

#[cfg(test)]
#[path = "checked_read_allocation_tests.rs"]
mod allocation_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn growth_after_the_first_read_consumes_at_most_the_admitted_size_plus_one() {
        use std::os::unix::fs::FileExt;
        let path = std::env::temp_dir().join(format!("exec-studio-read-{}", uuid::Uuid::new_v4()));
        std::fs::write(&path, [7_u8; 36]).unwrap();
        let file = File::open(&path).unwrap();
        let mut consumed = 0;
        let mut first = true;
        let outcome = read_with(36, |buffer, offset| {
            let count = file.read_at(buffer, offset)?;
            consumed += count;
            if first {
                first = false;
                let mut writer = std::fs::OpenOptions::new().append(true).open(&path)?;
                writer.write_all(&[8_u8; 64 * 1024])?;
            }
            Ok(count)
        });
        assert!(outcome.is_err());
        assert_eq!(consumed, 37);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn repeated_interruptions_refuse_within_the_finite_retry_budget() {
        let mut attempts = 0;
        let result = read_with(0, |_, _| {
            attempts += 1;
            if attempts <= 8 {
                Err(io::Error::from(io::ErrorKind::Interrupted))
            } else {
                Ok(0)
            }
        });
        assert!(result.is_err());
        assert!(attempts <= 8);
    }
}
