/// Applications an agent must never operate: Exec itself, anything that runs
/// commands, and anything that holds credentials or security settings.
const REFUSED_APPS: &[&str] = &[
    "exec",
    "terminal",
    "iterm",
    "iterm2",
    "warp",
    "ghostty",
    "alacritty",
    "kitty",
    "wezterm",
    "hyper",
    "script editor",
    "automator",
    "keychain access",
    "passwords",
    "1password",
    "bitwarden",
    "system settings",
    "system preferences",
];

pub(super) fn is_refused_app(name: &str) -> bool {
    let name = name.trim().to_lowercase();
    REFUSED_APPS.contains(&name.trim_end_matches(".app"))
}
