package inference

import "encoding/json"

// Usage is what one provider call consumed and what it cost.
//
// Consumption is a list of meters rather than a field per kind, so a new kind
// of usage (audio, images, web searches) is a new meter name, never a new
// field or column. Money is an exact decimal string in USD; an empty string
// means the provider did not report that amount.
type Usage struct {
	Meters []Meter `json:"meters"`
	// Cost is the provider-reported total charge for the call.
	Cost string `json:"cost_usd,omitempty"`
	// Raw is the provider's usage object as returned. Metering data only,
	// never content. Kept in the ledger so no reported field is lost; not
	// sent to clients.
	Raw json.RawMessage `json:"-"`
}

// Meter is one measured quantity. Quantities are integers because each unit
// is chosen at a granularity that makes them integral.
type Meter struct {
	Name     string `json:"meter"`
	Unit     Unit   `json:"unit"`
	Quantity int64  `json:"quantity"`
	// Cost is this meter's share of Usage.Cost when the provider itemizes it.
	Cost string `json:"cost_usd,omitempty"`
}

// Unit is the measure of a meter.
type Unit string

const (
	UnitToken       Unit = "token"
	UnitMillisecond Unit = "millisecond"
	UnitSeconds     Unit = "seconds"
	UnitCharacters  Unit = "characters"
)

// Well-known meters. Meters are independent measurements, not addends: for
// example reasoning_tokens are part of output_tokens, and cached_read_tokens
// part of input_tokens. The total token count is input_tokens + output_tokens.
const (
	MeterInputTokens       = "input_tokens"
	MeterOutputTokens      = "output_tokens"
	MeterReasoningTokens   = "reasoning_tokens"
	MeterCachedReadTokens  = "cached_read_tokens"
	MeterCachedWriteTokens = "cached_write_tokens"
	MeterInputAudioTokens  = "input_audio_tokens"
	MeterOutputAudioTokens = "output_audio_tokens"
	MeterInputAudioMS      = "input_audio_ms"
	MeterOutputAudioMS     = "output_audio_ms"
	MeterAudioSeconds      = "audio_seconds"
	MeterInputCharacters   = "input_characters"
)

// Add records a meter. Zero quantities are skipped: an absent meter means
// nothing of that kind was consumed. A repeated name accumulates.
func (u *Usage) Add(name string, unit Unit, quantity int64, cost string) {
	if quantity <= 0 {
		return
	}
	for i := range u.Meters {
		if u.Meters[i].Name == name {
			u.Meters[i].Quantity += quantity
			return
		}
	}
	u.Meters = append(u.Meters, Meter{Name: name, Unit: unit, Quantity: quantity, Cost: cost})
}

// Quantity returns a meter's quantity, or zero when it was not recorded.
func (u Usage) Quantity(name string) int64 {
	for _, meter := range u.Meters {
		if meter.Name == name {
			return meter.Quantity
		}
	}
	return 0
}
