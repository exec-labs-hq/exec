//! System and host identity queries.

#[tauri::command]
pub fn get_local_hostname() -> String {
    gethostname::gethostname().to_string_lossy().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_hostname_is_non_empty() {
        let name = get_local_hostname();
        assert!(!name.is_empty());
    }
}
