//! Curated built-in source adapters for all 14 supported agents.

pub mod antigravity;
pub mod claude_code;
pub mod codex;
pub mod command_code;
pub mod copilot;
pub mod cursor;
pub mod droid;
pub mod grok_build;
pub mod hermes;
pub mod kimi_code;
pub mod opencode;
pub mod pi;
pub mod prime_agent;
pub mod qwen_code;

use crate::contracts::SourceAdapter;
use crate::registry::*;

/// Returns an instance of the SourceAdapter for the given harness_id.
pub fn adapter_for(harness_id: &str) -> Option<Box<dyn SourceAdapter>> {
    let normalized = normalize_harness_id(harness_id)?;
    match normalized {
        HARNESS_ANTIGRAVITY => Some(Box::new(antigravity::AntigravityAdapter)),
        HARNESS_CLAUDE_CODE => Some(Box::new(claude_code::ClaudeCodeAdapter)),
        HARNESS_CODEX => Some(Box::new(codex::CodexAdapter)),
        HARNESS_COMMAND_CODE => Some(Box::new(command_code::CommandCodeAdapter)),
        HARNESS_COPILOT => Some(Box::new(copilot::CopilotAdapter)),
        HARNESS_CURSOR => Some(Box::new(cursor::CursorAdapter)),
        HARNESS_DROID => Some(Box::new(droid::DroidAdapter)),
        HARNESS_GROK_BUILD => Some(Box::new(grok_build::GrokBuildAdapter)),
        HARNESS_HERMES => Some(Box::new(hermes::HermesAdapter)),
        HARNESS_KIMI_CODE => Some(Box::new(kimi_code::KimiCodeAdapter)),
        HARNESS_OPENCODE => Some(Box::new(opencode::OpenCodeAdapter)),
        HARNESS_PI => Some(Box::new(pi::PiAdapter)),
        HARNESS_PRIME_AGENT => Some(Box::new(prime_agent::PrimeAgentAdapter)),
        HARNESS_QWEN_CODE => Some(Box::new(qwen_code::QwenCodeAdapter)),
        _ => None,
    }
}

/// Returns instances of all 14 built-in source adapters.
pub fn all_adapters() -> Vec<Box<dyn SourceAdapter>> {
    CANONICAL_HARNESS_IDS
        .iter()
        .filter_map(|&id| adapter_for(id))
        .collect()
}
