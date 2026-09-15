use super::*;

pub(super) fn repository_name(url: &str) -> Result<String, ServiceError> {
    if !(url.starts_with("https://") || url.starts_with("ssh://")) {
        return Err(safe_error(
            "invalid_input",
            "Enter an HTTPS or SSH Git repository URL.",
            false,
        ));
    }
    let authority = url
        .split_once("://")
        .map(|(_, rest)| rest.split('/').next().unwrap_or(""))
        .unwrap_or("");
    if authority.is_empty()
        || (url.starts_with("https://") && authority.contains('@'))
        || authority
            .split_once('@')
            .is_some_and(|(userinfo, _)| userinfo.contains(':'))
    {
        return Err(safe_error(
            "invalid_input",
            "Repository URLs must not contain embedded credentials.",
            false,
        ));
    }
    url.trim_end_matches('/')
        .rsplit('/')
        .next()
        .map(|name| name.trim_end_matches(".git"))
        .filter(|name| !name.is_empty() && *name != "." && *name != "..")
        .map(str::to_string)
        .ok_or_else(|| safe_error("invalid_input", "Enter a valid Git repository URL.", false))
}

pub(super) fn validate_repository_name(name: &str) -> Result<String, ServiceError> {
    let name = name.trim();
    let valid = !name.is_empty()
        && name.len() <= 80
        && !name.starts_with('.')
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_');
    if valid {
        Ok(name.to_string())
    } else {
        Err(safe_error(
            "invalid_input",
            "Repository names may contain only letters, numbers, '-' and '_'.",
            false,
        ))
    }
}

pub(super) fn validate_template_repository_name(
    template: &str,
    name: &str,
) -> Result<(), ServiceError> {
    if template == "nextjs" && name != name.to_ascii_lowercase() {
        return Err(safe_error(
            "invalid_input",
            "Next.js repository names must use lowercase letters, numbers, '-' and '_'.",
            false,
        ));
    }
    Ok(())
}
