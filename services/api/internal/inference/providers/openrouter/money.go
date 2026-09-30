package openrouter

import (
	"math"
	"strconv"
	"strings"
)

// moneyScale is the ledger's precision: numeric(24,12), a trillionth of a
// dollar. Providers report amounts at far coarser precision.
const moneyScale = 12

// money converts a provider amount to a decimal string, once, at the SDK
// boundary; everything downstream carries the string and never does
// floating-point arithmetic on money.
//
// The SDK decodes JSON numbers into float64, which cannot hold most decimals
// exactly: 0.0000198 may arrive as 0.000019800000000000003. Rounding to the
// ledger's twelve decimals recovers the digits the provider sent and discards
// that noise. Anything below a trillionth of a dollar is noise by definition.
//
// Absent, negative, or non-finite amounts yield "", meaning "not reported".
func money(value *float64) string {
	if value == nil || *value < 0 || math.IsNaN(*value) || math.IsInf(*value, 0) {
		return ""
	}
	text := strconv.FormatFloat(*value, 'f', moneyScale, 64)
	return strings.TrimSuffix(strings.TrimRight(text, "0"), ".")
}
