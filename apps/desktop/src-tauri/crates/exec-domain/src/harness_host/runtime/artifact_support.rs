//! Safe local artifact export-name projection.

pub fn safe_export_name(value: &str) -> String {
    let name: String = value
        .chars()
        .filter(|character| {
            !character.is_control() && !matches!(character, '/' | '\\' | ':' | '\0')
        })
        .take(120)
        .collect();
    let name = name.trim().trim_matches('.');
    if name.is_empty() {
        "saved-output".into()
    } else {
        name.into()
    }
}
