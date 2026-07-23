package inference

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"os"
	"strings"
	"time"
)

type PricingCatalog struct {
	Version        string                     `json:"version"`
	EffectiveAtRaw string                     `json:"effective_at"`
	Deepgram       map[string]DeepgramPricing `json:"deepgram"`
	Cartesia       map[string]CartesiaPricing `json:"cartesia"`
	EffectiveAt    time.Time                  `json:"-"`
}

type DeepgramPricing struct {
	BaseRatePerMinute string    `json:"base_rate_per_minute_usd"`
	DiarizationRate   string    `json:"diarization_rate_per_minute_usd"`
	RedactionRate     string    `json:"redaction_rate_per_minute_usd"`
	KeytermRate       string    `json:"keyterm_rate_per_minute_usd"`
	Profile           string    `json:"profile"`
	Version           string    `json:"-"`
	EffectiveAt       time.Time `json:"-"`
}

type CartesiaPricing struct {
	Mode                        string    `json:"mode"`
	RatePerMillionCharactersUSD string    `json:"rate_per_million_characters_usd,omitempty"`
	CreditsPerMillionCharacters string    `json:"credits_per_million_characters,omitempty"`
	EffectiveUSDPerCredit       string    `json:"effective_usd_per_credit,omitempty"`
	Plan                        string    `json:"plan,omitempty"`
	IncludedCredits             string    `json:"included_credits,omitempty"`
	PlanPriceUSD                string    `json:"plan_price_usd,omitempty"`
	Profile                     string    `json:"profile"`
	Version                     string    `json:"-"`
	EffectiveAt                 time.Time `json:"-"`
}

type DeepgramFeatures struct{ Diarization, Redaction, Keyterm bool }

type DirectCost struct {
	Profile, Version, BillingUnit, Quantity, UnitRateUSD, TotalUSD string
	ProviderCredits                                                string
	EffectiveAt                                                    time.Time
	Features                                                       map[string]any
	Accuracy, Status                                               string
}

func LoadPricingCatalog(path string) (*PricingCatalog, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read direct pricing: %w", err)
	}
	var catalog PricingCatalog
	dec := json.NewDecoder(strings.NewReader(string(data)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&catalog); err != nil {
		return nil, fmt.Errorf("decode direct pricing: %w", err)
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		return nil, errors.New("direct pricing contains trailing JSON")
	}
	if catalog.Version == "" {
		return nil, errors.New("direct pricing version is required")
	}
	catalog.EffectiveAt, err = time.Parse(time.RFC3339, catalog.EffectiveAtRaw)
	if err != nil {
		return nil, errors.New("direct pricing effective_at must be RFC3339")
	}
	for model, pricing := range catalog.Deepgram {
		if err := validateDecimals(pricing.BaseRatePerMinute, pricing.DiarizationRate, pricing.RedactionRate, pricing.KeytermRate); err != nil {
			return nil, fmt.Errorf("deepgram %s: %w", model, err)
		}
		if pricing.Profile == "" {
			return nil, fmt.Errorf("deepgram %s profile is required", model)
		}
		pricing.Version, pricing.EffectiveAt = catalog.Version, catalog.EffectiveAt
		catalog.Deepgram[normalizeModel(model)] = pricing
		if normalizeModel(model) != model {
			delete(catalog.Deepgram, model)
		}
	}
	for model, pricing := range catalog.Cartesia {
		if pricing.Mode != "character" && pricing.Mode != "credits" {
			return nil, fmt.Errorf("cartesia %s mode must be character or credits", model)
		}
		if pricing.Profile == "" {
			return nil, fmt.Errorf("cartesia %s profile is required", model)
		}
		if err := validateDecimals(pricing.RatePerMillionCharactersUSD, pricing.CreditsPerMillionCharacters, pricing.EffectiveUSDPerCredit, pricing.IncludedCredits, pricing.PlanPriceUSD); err != nil {
			return nil, fmt.Errorf("cartesia %s: %w", model, err)
		}
		if pricing.Mode == "character" && pricing.RatePerMillionCharactersUSD == "" {
			return nil, fmt.Errorf("cartesia %s character rate is required", model)
		}
		pricing.Version, pricing.EffectiveAt = catalog.Version, catalog.EffectiveAt
		catalog.Cartesia[normalizeModel(model)] = pricing
		if normalizeModel(model) != model {
			delete(catalog.Cartesia, model)
		}
	}
	return &catalog, nil
}

func (c *PricingCatalog) DeepgramFor(model string) DeepgramPricing {
	if c != nil {
		if pricing, ok := c.Deepgram[normalizeModel(model)]; ok {
			return pricing
		}
	}
	return DeepgramPricing{Profile: "deepgram/" + normalizeModel(model), Version: catalogVersion(c), EffectiveAt: catalogEffectiveAt(c)}
}

func (c *PricingCatalog) CartesiaFor(model string) CartesiaPricing {
	if c != nil {
		if pricing, ok := c.Cartesia[normalizeModel(model)]; ok {
			return pricing
		}
	}
	return CartesiaPricing{Profile: "cartesia/" + normalizeModel(model), Version: catalogVersion(c), EffectiveAt: catalogEffectiveAt(c)}
}

func CalculateDeepgramCost(audioBytes int64, sampleRate, channels int, pricing DeepgramPricing, features DeepgramFeatures) (DirectCost, string, string, int64, error) {
	if audioBytes < 0 || sampleRate <= 0 || channels <= 0 {
		return DirectCost{}, "", "", 0, errors.New("invalid audio dimensions")
	}
	processed := new(big.Rat).SetFrac(big.NewInt(audioBytes), big.NewInt(int64(sampleRate*2*channels)))
	billable := new(big.Rat).Mul(processed, big.NewRat(int64(channels), 1))
	minutes := new(big.Rat).Quo(billable, big.NewRat(60, 1))
	ms := new(big.Int).Quo(new(big.Int).Mul(processed.Num(), big.NewInt(1000)), processed.Denom()).Int64()
	if pricing.BaseRatePerMinute == "" {
		return unavailableCost(pricing.Profile, pricing.Version, pricing.EffectiveAt, "audio_minute", minutes.FloatString(8)), processed.FloatString(8), billable.FloatString(8), ms, nil
	}
	rate, err := decimalRat(pricing.BaseRatePerMinute)
	if err != nil {
		return DirectCost{}, "", "", 0, err
	}
	featureMap := map[string]any{}
	for _, f := range []struct {
		enabled   bool
		name, raw string
	}{{features.Diarization, "diarization", pricing.DiarizationRate}, {features.Redaction, "redaction", pricing.RedactionRate}, {features.Keyterm, "keyterm", pricing.KeytermRate}} {
		if !f.enabled {
			continue
		}
		x, e := decimalRat(f.raw)
		if e != nil {
			return DirectCost{}, "", "", 0, e
		}
		rate.Add(rate, x)
		featureMap[f.name] = f.raw
	}
	cost := new(big.Rat).Mul(minutes, rate)
	return DirectCost{Profile: pricing.Profile, Version: pricing.Version, BillingUnit: "audio_minute", Quantity: minutes.FloatString(8), UnitRateUSD: rate.FloatString(8), TotalUSD: cost.FloatString(8), EffectiveAt: pricing.EffectiveAt, Features: featureMap, Accuracy: "contract_calculated", Status: "final"}, processed.FloatString(8), billable.FloatString(8), ms, nil
}

func CalculateCartesiaCost(characters int64, pricing CartesiaPricing) (DirectCost, error) {
	if characters < 0 {
		return DirectCost{}, errors.New("invalid character count")
	}
	millionCharacters := new(big.Rat).SetFrac(big.NewInt(characters), big.NewInt(1_000_000))
	if pricing.Mode == "" {
		return unavailableCost(pricing.Profile, pricing.Version, pricing.EffectiveAt, "million_characters", millionCharacters.FloatString(8)), nil
	}
	if pricing.Mode == "character" {
		rate, err := decimalRat(pricing.RatePerMillionCharactersUSD)
		if err != nil {
			return DirectCost{}, err
		}
		cost := new(big.Rat).Mul(millionCharacters, rate)
		return DirectCost{Profile: pricing.Profile, Version: pricing.Version, BillingUnit: "million_characters", Quantity: millionCharacters.FloatString(8), UnitRateUSD: rate.FloatString(8), TotalUSD: cost.FloatString(8), EffectiveAt: pricing.EffectiveAt, Features: map[string]any{}, Accuracy: "contract_calculated", Status: "final"}, nil
	}
	features := map[string]any{"plan": pricing.Plan, "included_credits": pricing.IncludedCredits, "plan_price_usd": pricing.PlanPriceUSD}
	if pricing.CreditsPerMillionCharacters == "" {
		c := unavailableCost(pricing.Profile, pricing.Version, pricing.EffectiveAt, "provider_credit", "0.00000000")
		c.Features = features
		return c, nil
	}
	creditsRate, err := decimalRat(pricing.CreditsPerMillionCharacters)
	if err != nil {
		return DirectCost{}, err
	}
	credits := new(big.Rat).Mul(millionCharacters, creditsRate)
	if pricing.EffectiveUSDPerCredit == "" {
		c := unavailableCost(pricing.Profile, pricing.Version, pricing.EffectiveAt, "provider_credit", credits.FloatString(8))
		c.ProviderCredits = credits.FloatString(8)
		c.Features = features
		return c, nil
	}
	usdRate, err := decimalRat(pricing.EffectiveUSDPerCredit)
	if err != nil {
		return DirectCost{}, err
	}
	cost := new(big.Rat).Mul(credits, usdRate)
	return DirectCost{Profile: pricing.Profile, Version: pricing.Version, BillingUnit: "provider_credit", Quantity: credits.FloatString(8), UnitRateUSD: usdRate.FloatString(8), TotalUSD: cost.FloatString(8), ProviderCredits: credits.FloatString(8), EffectiveAt: pricing.EffectiveAt, Features: features, Accuracy: "estimated", Status: "final"}, nil
}

func unavailableCost(profile, version string, effectiveAt time.Time, unit, quantity string) DirectCost {
	return DirectCost{Profile: profile, Version: version, BillingUnit: unit, Quantity: quantity, UnitRateUSD: "0.00000000", TotalUSD: "0.00000000", EffectiveAt: effectiveAt, Features: map[string]any{}, Accuracy: "unknown", Status: "unavailable"}
}
func validateDecimals(values ...string) error {
	for _, value := range values {
		if value == "" {
			continue
		}
		if _, err := decimalRat(value); err != nil {
			return err
		}
	}
	return nil
}
func decimalRat(raw string) (*big.Rat, error) {
	r, ok := new(big.Rat).SetString(raw)
	if !ok || r.Sign() < 0 {
		return nil, errors.New("invalid non-negative decimal price")
	}
	return r, nil
}
func normalizeModel(model string) string {
	model = strings.ToLower(strings.TrimSpace(model))
	if i := strings.LastIndex(model, "/"); i >= 0 {
		model = model[i+1:]
	}
	return model
}
func catalogVersion(c *PricingCatalog) string {
	if c == nil {
		return "unconfigured"
	}
	return c.Version
}
func catalogEffectiveAt(c *PricingCatalog) time.Time {
	if c == nil {
		return time.Time{}
	}
	return c.EffectiveAt
}
