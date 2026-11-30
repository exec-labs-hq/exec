//! Webview entry points: record one metric, and read or change the person's choice.
//!
//! The webview is an untrusted caller. Settings commands are restricted to the
//! Console primary webview, and `metric_record` accepts only primary webviews and
//! the renderer-origin metrics defined in the catalog.

use std::collections::BTreeMap;

use serde::Deserialize;

use crate::reliability::ServiceError;
use crate::ui_webview::{is_console, is_primary, CallerWebview};

use super::settings::MetricsConsentState;
use super::State;

/// A label set larger than any catalog metric has is refused before it is read.
const MAX_LABELS: usize = 8;
const MAX_TEXT: usize = 64;
const FORBIDDEN_SETTINGS_MESSAGE: &str = "Settings can only be changed from Exec Console.";

/// Only renderer-origin metrics may be recorded over WebView IPC.
const RENDERER_METRICS: &[&str] = &[
    exec_runtime_metrics::UI_FEATURE_USED_TOTAL,
    exec_runtime_metrics::UI_ERROR_TOASTS_TOTAL,
    exec_runtime_metrics::UI_ONBOARDING_ENDED_TOTAL,
    exec_runtime_metrics::UI_ONBOARDING_SCREEN_PRACTICE_TOTAL,
    exec_runtime_metrics::APP_IPC_TIMEOUTS_TOTAL,
];

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MetricRecord {
    name: String,
    #[serde(default)]
    labels: BTreeMap<String, String>,
    /// Defaults to 1, which is what a counter wants.
    #[serde(default)]
    value: Option<f64>,
}

fn is_renderer_metric(name: &str) -> bool {
    RENDERER_METRICS.contains(&name)
}

fn should_record(primary_webview: bool, event: &MetricRecord) -> bool {
    primary_webview
        && event.labels.len() <= MAX_LABELS
        && event.name.len() <= MAX_TEXT
        && event
            .labels
            .iter()
            .all(|(k, v)| k.len() <= MAX_TEXT && v.len() <= MAX_TEXT)
        && is_renderer_metric(&event.name)
}

fn authorize_console_settings(
    console_webview: bool,
    command: &'static str,
) -> Result<(), ServiceError> {
    if console_webview {
        return Ok(());
    }
    tracing::warn!(
        target: "metrics",
        command,
        code = "forbidden",
        "metrics settings command refused for non-console webview"
    );
    Err(ServiceError::new(
        "forbidden",
        FORBIDDEN_SETTINGS_MESSAGE,
        false,
    ))
}

/// Records one metric from a primary webview. Never fails: an unauthorized or
/// invalid record is dropped or counted so instrumentation cannot break UI flows.
#[tauri::command]
pub fn metric_record<R: tauri::Runtime>(webview: CallerWebview<R>, event: MetricRecord) {
    record_for_caller(is_primary(&webview), &event);
}

fn record_for_caller(primary_webview: bool, event: &MetricRecord) {
    if !should_record(primary_webview, event) {
        return;
    }
    let labels: Vec<(&str, &str)> = event
        .labels
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    exec_runtime_metrics::record(&event.name, event.value.unwrap_or(1.0), &labels);
}

/// Reads whether usage data collection is enabled and whether an environment variable locks it.
#[tauri::command]
pub fn metrics_enabled<R: tauri::Runtime>(
    webview: CallerWebview<R>,
) -> Result<MetricsConsentState, ServiceError> {
    authorize_console_settings(is_console(&webview), "metrics_enabled")?;
    Ok(State::consent_state())
}

/// Turns usage data collection on or off from Exec Console.
#[tauri::command]
pub fn set_metrics_enabled<R: tauri::Runtime>(
    webview: CallerWebview<R>,
    enabled: bool,
) -> Result<MetricsConsentState, ServiceError> {
    authorize_console_settings(is_console(&webview), "set_metrics_enabled")?;
    State::set_global_consent(enabled)
}

#[cfg(test)]
#[path = "commands_tests.rs"]
mod tests;
