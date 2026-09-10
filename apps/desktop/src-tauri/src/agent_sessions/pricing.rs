//! Model rate card and cost estimation for coding harnesses.
//!
//! Provides deterministic USD estimation (in micro-USD: 1 USD = 1,000,000 micro-USD)
//! when a local harness session records token counts but no explicit dollar cost
//! (e.g. Codex or Claude Code), or to compute prompt-cache savings.

/// Model rate card entry with prices in micro-USD per 1,000,000 tokens ($/MTok).
#[derive(Debug, Clone, Copy)]
pub struct ModelRates {
    /// USD per 1,000,000 input tokens.
    pub input_microusd_per_m: u64,
    /// USD per 1,000,000 output tokens.
    pub output_microusd_per_m: u64,
    /// USD per 1,000,000 cache-write (prompt creation) tokens.
    pub cache_write_microusd_per_m: u64,
    /// USD per 1,000,000 cache-read tokens.
    pub cache_read_microusd_per_m: u64,
}

impl ModelRates {
    pub const fn new(
        input_usd_per_m: f64,
        output_usd_per_m: f64,
        cache_write_usd_per_m: f64,
        cache_read_usd_per_m: f64,
    ) -> Self {
        Self {
            input_microusd_per_m: (input_usd_per_m * 1_000_000.0) as u64,
            output_microusd_per_m: (output_usd_per_m * 1_000_000.0) as u64,
            cache_write_microusd_per_m: (cache_write_usd_per_m * 1_000_000.0) as u64,
            cache_read_microusd_per_m: (cache_read_usd_per_m * 1_000_000.0) as u64,
        }
    }

    /// Calculate total cost in micro-USD for the given token quantities.
    /// Uses saturating arithmetic to avoid overflow on large token volumes.
    pub fn calculate_cost_microusd(
        &self,
        input_tokens: u64,
        output_tokens: u64,
        cached_read_tokens: u64,
        cached_write_tokens: u64,
    ) -> u64 {
        let in_cost = (input_tokens as u128)
            .saturating_mul(self.input_microusd_per_m as u128)
            .div_euclid(1_000_000);
        let out_cost = (output_tokens as u128)
            .saturating_mul(self.output_microusd_per_m as u128)
            .div_euclid(1_000_000);
        let cr_cost = (cached_read_tokens as u128)
            .saturating_mul(self.cache_read_microusd_per_m as u128)
            .div_euclid(1_000_000);
        let cw_cost = (cached_write_tokens as u128)
            .saturating_mul(self.cache_write_microusd_per_m as u128)
            .div_euclid(1_000_000);

        let total = in_cost
            .saturating_add(out_cost)
            .saturating_add(cr_cost)
            .saturating_add(cw_cost);

        u64::try_from(total).unwrap_or(u64::MAX)
    }
}

/// Resolve model rates by matching canonical identifiers or family names.
pub fn lookup_model_rates(model_name: Option<&str>) -> ModelRates {
    let Some(raw_name) = model_name else {
        return default_rate();
    };

    let model = raw_name.to_ascii_lowercase();

    // Claude models
    if model.contains("opus-4-8")
        || model.contains("opus-4-5")
        || model.contains("opus-5")
        || model.contains("opus-4.5")
        || model.contains("opus-4.8")
    {
        // Opus 4.5+ : $5.00/M in, $25.00/M out, $6.25/M cache write, $0.50/M cache read
        ModelRates::new(5.0, 25.0, 6.25, 0.50)
    } else if model.contains("opus") {
        // Claude 3 Opus legacy: $15.00/M in, $75.00/M out, $18.75/M cw, $1.50/M cr
        ModelRates::new(15.0, 75.0, 18.75, 1.50)
    } else if model.contains("sonnet-5") {
        // Sonnet 5: $2.00/M in, $10.00/M out, $2.50/M cw, $0.20/M cr
        ModelRates::new(2.0, 10.0, 2.50, 0.20)
    } else if model.contains("sonnet-4-6")
        || model.contains("sonnet-4-5")
        || model.contains("sonnet-3-7")
        || model.contains("sonnet-3.7")
        || model.contains("sonnet-3-5")
        || model.contains("sonnet-3.5")
        || model.contains("sonnet")
    {
        // Sonnet 3.5 / 3.7 / 4.5: $3.00/M in, $15.00/M out, $3.75/M cw, $0.30/M cr
        ModelRates::new(3.0, 15.0, 3.75, 0.30)
    } else if model.contains("haiku") {
        // Haiku: $0.80/M in, $4.00/M out, $1.00/M cw, $0.08/M cr
        ModelRates::new(0.80, 4.0, 1.00, 0.08)
    } else if model.contains("fable") {
        // Claude Fable: $10.00/M in, $50.00/M out, $12.50/M cw, $1.00/M cr
        ModelRates::new(10.0, 50.0, 12.50, 1.00)
    }
    // OpenAI models
    else if model.contains("gpt-5.5-pro") {
        // GPT-5.5 Pro: $30.00/M in, $180.00/M out
        ModelRates::new(30.0, 180.0, 0.0, 0.0)
    } else if model.contains("gpt-5.6-sol") || model.contains("gpt-5.5") {
        // GPT-5.6 Sol / GPT-5.5: $5.00/M in, $30.00/M out, $6.25/M cw, $0.50/M cr
        ModelRates::new(5.0, 30.0, 6.25, 0.50)
    } else if model.contains("gpt-5.6-terra")
        || model.contains("gpt-5.6-luna")
        || model.contains("gpt-5.4")
    {
        // GPT-5.6 Terra / Luna / GPT-5.4: $2.50/M in, $15.00/M out, $3.125/M cw, $0.25/M cr
        ModelRates::new(2.50, 15.0, 3.125, 0.25)
    } else if model.contains("o1-mini") || model.contains("o3-mini") {
        // o1-mini / o3-mini: $1.10/M in, $4.40/M out, $0.55/M cr
        ModelRates::new(1.10, 4.40, 0.0, 0.55)
    } else if model.contains("o1") || model.contains("o3") {
        // o1 / o3: $15.00/M in, $60.00/M out, $7.50/M cr
        ModelRates::new(15.0, 60.0, 0.0, 7.50)
    } else if model.contains("4o-mini") {
        // GPT-4o-mini: $0.15/M in, $0.60/M out, $0.075/M cr
        ModelRates::new(0.15, 0.60, 0.0, 0.075)
    } else if model.contains("4o") {
        // GPT-4o: $2.50/M in, $10.00/M out, $1.25/M cr
        ModelRates::new(2.50, 10.0, 0.0, 1.25)
    } else {
        default_rate()
    }
}

/// Fallback blended development rate ($3.00/M in, $15.00/M out, $3.75/M cw, $0.30/M cr).
fn default_rate() -> ModelRates {
    ModelRates::new(3.0, 15.0, 3.75, 0.30)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calculates_costs_accurately() {
        let rates = ModelRates::new(5.0, 25.0, 6.25, 0.50);
        let cost = rates.calculate_cost_microusd(100_000, 10_000, 200_000, 50_000);
        assert_eq!(cost, 1_162_500);
    }

    #[test]
    fn looks_up_known_models() {
        let rates = lookup_model_rates(Some("gpt-5.6-terra"));
        assert_eq!(rates.input_microusd_per_m, 2_500_000);
        assert_eq!(rates.output_microusd_per_m, 15_000_000);

        let rates_claude = lookup_model_rates(Some("claude-opus-5"));
        assert_eq!(rates_claude.input_microusd_per_m, 5_000_000);
        assert_eq!(rates_claude.output_microusd_per_m, 25_000_000);
    }
}
