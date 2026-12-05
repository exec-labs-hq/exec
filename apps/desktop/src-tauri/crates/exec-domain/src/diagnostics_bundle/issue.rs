//! Version-only GitHub issue URLs. Diagnostic evidence stays in the local archive.

use url::Url;

use super::BuildInfo;

// Change the destination for all in-app reports here if the release repository moves.
const REPOSITORY_URL: &str = "https://github.com/exec-labs-hq/exec";

pub fn issue_url(build: &BuildInfo) -> String {
    let mut url = Url::parse(&format!("{REPOSITORY_URL}/issues/new"))
        .expect("the report repository URL is valid");
    let body = format!(
        "### What happened\n\n\n### Environment\n- Exec {} ({})\n",
        build.app_version, build.channel
    );
    let body = if build.os == "macos" {
        format!("{body}- macOS {}\n", build.os_version)
    } else {
        body
    };
    url.query_pairs_mut()
        .append_pair("title", "Bug report")
        .append_pair("body", &body);
    url.into()
}

#[cfg(test)]
#[path = "issue_tests.rs"]
mod tests;
