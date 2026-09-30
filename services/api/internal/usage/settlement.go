package usage

import (
	"bytes"
	"encoding/json"
	"strings"
	"unicode/utf8"

	"github.com/exec/api/internal/inference"
)

// Ledger column bounds from the inference_requests migrations.
const (
	maxLedgerRequestID = 255
	maxLedgerProvider  = 100
	maxLedgerModel     = 255
	maxLedgerErrorCode = 100
	// maxProviderReport bounds the stored usage report. OpenRouter's is well
	// under 1 KiB; anything near this size is not a usage report.
	maxProviderReport = 64 << 10
)

// settlement is an Outcome reduced to values the schema accepts. Building it
// never fails: a malformed optional detail is dropped and named in dropped, so
// a paid call always settles.
type settlement struct {
	status, providerRequestID, modelResolved, errorCode, costState, report string
	cost                                                                   *string
	durationMS                                                             int64
	meters                                                                 []inference.Meter
	dropped                                                                []string
}

func settlementFor(outcome inference.Outcome) settlement {
	s := settlement{
		status:        string(outcome.Status),
		modelResolved: storableText(outcome.ModelResolved, maxLedgerModel),
		errorCode:     storableText(outcome.ErrorCode, maxLedgerErrorCode),
		durationMS:    max(outcome.Duration.Milliseconds(), 0),
	}
	// An identifier is dropped rather than truncated: a clipped ID is a
	// different ID, and could collide with a real one.
	if id := outcome.ProviderRequestID; id != "" {
		if storableText(id, maxLedgerRequestID) == id {
			s.providerRequestID = id
		} else {
			s.dropped = append(s.dropped, "provider_request_id")
		}
	}
	switch {
	case outcome.Cost == inference.CostNone:
		zero := "0"
		s.costState, s.cost = "none", &zero
	case outcome.Cost == inference.CostReported && decimalUSD.MatchString(outcome.Usage.Cost):
		cost := outcome.Usage.Cost
		s.costState, s.cost = "reported", &cost
	default:
		if outcome.Cost == inference.CostReported {
			s.dropped = append(s.dropped, "cost_usd")
		}
		s.costState = "unknown" // NULL: a charge may exist, its amount is unknown
	}
	if outcome.Cost != inference.CostNone { // refused before running: nothing was consumed
		var dropped []string
		s.meters, dropped = storableMeters(outcome.Usage.Meters)
		s.dropped = append(s.dropped, dropped...)
	}
	var ok bool
	if s.report, ok = storableReport(outcome.Usage.Raw); !ok {
		s.dropped = append(s.dropped, "provider_report")
	}
	return s
}

// degraded returns the settlement with its next layer of detail removed, for
// when the database refused this one. First the free-form provider details go,
// then the usage itself, leaving a header that can always be written.
func (s settlement) degraded() (settlement, bool) {
	switch {
	case s.providerRequestID != "" || s.modelResolved != "" || s.report != "{}":
		s.providerRequestID, s.modelResolved, s.report = "", "", "{}"
		s.dropped = append(s.dropped, "provider details")
		return s, true
	case len(s.meters) > 0 || s.costState == "reported":
		s.meters = nil
		if s.costState == "reported" {
			s.costState, s.cost = "unknown", nil
		}
		s.dropped = append(s.dropped, "usage")
		return s, true
	default:
		return s, false
	}
}

// storableReport accepts only a bounded JSON object, matching the column. jsonb
// rejects the \u0000 escape, so a report carrying one is not storable either.
func storableReport(raw json.RawMessage) (string, bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return "{}", true
	}
	if len(trimmed) > maxProviderReport || trimmed[0] != '{' || !json.Valid(trimmed) ||
		bytes.Contains(trimmed, []byte(`\u0000`)) {
		return "{}", false
	}
	return string(trimmed), true
}

// storableText makes text Postgres accepts within a column bound: NUL bytes
// and invalid UTF-8 removed, and clipped on a rune boundary, never mid-rune.
// Column bounds count characters, so a byte bound is always within them.
func storableText(value string, limit int) string {
	value = strings.ToValidUTF8(strings.ReplaceAll(value, "\x00", ""), "")
	if len(value) <= limit {
		return value
	}
	cut := limit
	for cut > 0 && !utf8.RuneStart(value[cut]) {
		cut--
	}
	return value[:cut]
}
