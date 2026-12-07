/// Which WebKit step the helper gave up on. The helper only ever reports these five fixed sentences, so the tag is
/// safe to keep: it names the step (load, script, snapshot) without carrying paths or page content.
pub(super) fn webkit_step_tag(message: &str) -> &'static str {
    match message {
        "Motion page failed to load in time." => "page_load",
        "Motion page script execution failed." => "script",
        "Could not capture motion frame." => "snapshot",
        "Capture session is closed." => "session_closed",
        "Could not build motion capture URL." => "bad_url",
        _ => "unlisted",
    }
}
