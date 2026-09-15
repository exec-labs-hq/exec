use super::*;

// ---------------------------------------------------------------------------
// Resolved launch
// ---------------------------------------------------------------------------

/// A concrete program plus literal argv, resolved and ready to spawn.
///
/// This is produced once per start generation and then held immutable by that
/// generation. A settings edit after the process starts affects the next launch
/// only, so a running terminal can always be explained by what was true when it
/// started.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedLaunch {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub display_name: String,
}

// ---------------------------------------------------------------------------
// Validated custom definition
// ---------------------------------------------------------------------------

/// A custom definition after decoding and validation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CustomTerminalAgent {
    pub id: String,
    pub label: String,
    pub description: Option<String>,
    pub program: PathBuf,
    pub launch_args: Vec<String>,
    pub probe_args: Vec<String>,
    pub enabled: bool,
    pub verified_at: Option<i64>,
    pub verified_version: Option<String>,
}

impl CustomTerminalAgent {
    pub fn from_stored(stored: &StoredTerminalAgent) -> Result<Self, ServiceError> {
        // A record written by a newer build may mean something this build does
        // not understand. Refuse it rather than launch a partial interpretation.
        if stored.schema_version > DEFINITION_SCHEMA_VERSION {
            return Err(agent_error(REASON_DEFINITION_UNAVAILABLE));
        }
        let decode = |json: &str| -> Result<Vec<String>, ServiceError> {
            serde_json::from_str::<Vec<String>>(json).map_err(|_| agent_error(REASON_INVALID))
        };
        Ok(Self {
            id: stored.id.clone(),
            label: stored.label.clone(),
            description: stored.description.clone(),
            program: PathBuf::from(&stored.program),
            launch_args: decode(&stored.launch_args_json)?,
            probe_args: decode(&stored.probe_args_json)?,
            enabled: stored.enabled,
            verified_at: stored.verified_at,
            verified_version: stored.verified_version.clone(),
        })
    }
}

/// What the renderer sends when creating or updating a custom agent.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalAgentDraft {
    pub label: String,
    pub description: Option<String>,
    pub program: String,
    pub launch_args: Vec<String>,
    pub probe_args: Vec<String>,
    pub enabled: bool,
}

/// A draft after native validation. Construction is the validation.
pub struct ValidatedDraft {
    pub label: String,
    pub description: Option<String>,
    pub program: PathBuf,
    pub launch_args: Vec<String>,
    pub probe_args: Vec<String>,
    pub enabled: bool,
}

impl ValidatedDraft {
    /// Validate a draft natively, regardless of what the renderer already
    /// checked. Renderer validation is a convenience for the person; this is the
    /// contract.
    pub fn new(draft: &TerminalAgentDraft) -> Result<Self, ServiceError> {
        let invalid = || agent_error(REASON_INVALID);

        let label = draft.label.trim().to_string();
        if label.is_empty() || label.chars().count() > MAX_LABEL_CHARS {
            return Err(invalid());
        }
        let description = draft
            .description
            .as_ref()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        if description
            .as_ref()
            .is_some_and(|value| value.chars().count() > MAX_DESCRIPTION_CHARS)
        {
            return Err(invalid());
        }

        let program = draft.program.trim();
        // Absolute only. A bare name would be resolved against a PATH that can
        // differ between validation and launch, which is a different program
        // than the one the person tested.
        if program.is_empty()
            || program.len() > MAX_PROGRAM_CHARS
            || !Path::new(program).is_absolute()
            || program.contains('\0')
        {
            return Err(invalid());
        }
        let program = canonical_executable(Path::new(program))
            .ok_or_else(|| agent_error(REASON_NOT_EXECUTABLE))?;

        let tokens = |raw: &[String]| -> Result<Vec<String>, ServiceError> {
            if raw.len() > MAX_ARGS {
                return Err(invalid());
            }
            raw.iter()
                .map(|token| {
                    // Whitespace-only and NUL-bearing tokens are rejected rather
                    // than trimmed away: silently changing what will be executed
                    // is worse than refusing an obvious mistake.
                    if token.is_empty()
                        || token.trim().is_empty()
                        || token.contains('\0')
                        || token.chars().count() > MAX_ARG_CHARS
                    {
                        Err(invalid())
                    } else {
                        Ok(token.clone())
                    }
                })
                .collect()
        };

        let probe_args = tokens(&draft.probe_args)?;
        if probe_args.is_empty() {
            // Without a probe there is no way to prove the program works, and an
            // unverifiable custom agent must not become launchable.
            return Err(invalid());
        }

        Ok(Self {
            label,
            description,
            program,
            launch_args: tokens(&draft.launch_args)?,
            probe_args,
            enabled: draft.enabled,
        })
    }
}
