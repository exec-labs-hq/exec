use super::*;

pub mod availability;
mod catalog;
mod definitions;
mod fresh_launch;
mod managed_terminals;
mod resume;

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct CachedProbe {
    identity: String,
    version: Option<String>,
    reason: Option<&'static str>,
    checked_at: i64,
}

/// Detection state and catalog resolution for Terminal agents.
///
/// Held as Tauri managed state. All of its methods are blocking and are called
/// from `spawn_blocking`; none of them may run on the UI main thread.
pub struct TerminalAgentService {
    probe_cache: Mutex<HashMap<String, CachedProbe>>,
    /// Advances on every mutation so the renderer can invalidate its own cache
    /// without polling for content changes.
    revision: Mutex<u64>,
}

impl TerminalAgentService {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            probe_cache: Mutex::new(HashMap::new()),
            revision: Mutex::new(1),
        })
    }

    pub fn revision(&self) -> u64 {
        self.revision.lock().map(|value| *value).unwrap_or(0)
    }

    /// Invalidate cached catalog readers after a terminal executable changes.
    pub fn bump_revision(&self) {
        if let Ok(mut revision) = self.revision.lock() {
            *revision = revision.wrapping_add(1);
        }
    }

    /// Tier 1: where is this curated agent's program, if anywhere.
    ///
    /// **Never spawns and never blocks.** This is what makes AC13 true: opening
    /// the workspace menu is a filesystem scan, not a process launch, and not a
    /// wait on one either.
    ///
    /// That is why it reads the login snapshot only if it already exists.
    /// Calling `login_environment()` here would have made listing agents start a
    /// shell, which is the precise thing AC13 forbids and a menu has no business
    /// doing.
    ///
    /// Search order, most specific first:
    ///
    /// 1. An explicit override, because a person who chose a path already
    ///    answered this question and should not be second-guessed.
    /// 2. The captured login `PATH`, when a previous action captured it.
    /// 3. The static path set, which is always available.
    ///
    /// Before the first capture, an agent installed only under a version manager
    /// may be missed. That resolves itself: the background refresh captures the
    /// environment, bumps the catalog revision, and the surface repaints.
    fn discover_curated(
        &self,
        descriptor: &CuratedTerminalAgent,
        overrides: &HashMap<String, String>,
    ) -> Option<PathBuf> {
        self.discover_program(
            descriptor.executable_key,
            descriptor.program_candidates,
            overrides,
        )
    }

    fn discover_program(
        &self,
        executable_key: &str,
        program_candidates: &[&str],
        overrides: &HashMap<String, String>,
    ) -> Option<PathBuf> {
        if let Some(chosen) = overrides
            .get(executable_key)
            .or_else(|| match executable_key {
                "antigravity" => overrides.get("antigravity_cli"),
                "antigravity_cli" => overrides.get("antigravity"),
                _ => None,
            })
        {
            return canonical_executable(Path::new(chosen));
        }
        let found = match login_environment_if_captured() {
            Some(environment) => environment.resolve_program(program_candidates),
            None => resolve_program_in(&static_path_set(), program_candidates),
        };
        found.and_then(|path| canonical_executable(&path))
    }

    /// Tier 2, cache-first. Returns `None` when no answer is known yet, which is
    /// not a failure: it means the version is not displayed until a background
    /// refresh fills it in.
    fn cached_probe(&self, program: &Path) -> Option<CachedProbe> {
        let identity = binary_identity(program)?;
        let cache = self.probe_cache.lock().ok()?;
        cache
            .get(identity.as_str())
            .filter(|entry| entry.identity == identity)
            .filter(|entry| now_seconds() - entry.checked_at < PROBE_CACHE_TTL_SECONDS)
            .cloned()
    }

    /// Tier 2, forced. Runs the probe and records it.
    fn probe_and_cache(&self, program: &Path, args: &[String]) -> ProbeResult {
        let result = run_probe(program, args);
        if let (Some(identity), Ok(mut cache)) = (binary_identity(program), self.probe_cache.lock())
        {
            cache.insert(
                identity.clone(),
                CachedProbe {
                    identity,
                    version: result.version.clone(),
                    reason: result.reason,
                    checked_at: now_seconds(),
                },
            );
        }
        result
    }
}

pub fn now_seconds() -> i64 {
    chrono::Utc::now().timestamp()
}
