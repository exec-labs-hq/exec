package openrouter

import (
	"math"
	"math/big"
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

func parseMoney(value *float64) (*big.Rat, bool) {
	text := money(value)
	if text == "" {
		return nil, false
	}
	amount, ok := new(big.Rat).SetString(text)
	if !ok || amount.Sign() < 0 {
		return nil, false
	}
	return amount, true
}

func formatRat(value *big.Rat) string {
	if value == nil {
		return ""
	}
	return strings.TrimSuffix(strings.TrimRight(value.FloatString(moneyScale), "0"), ".")
}

func maxMoney(a, b string) string {
	if a == "" {
		return b
	}
	if b == "" {
		return a
	}
	ra, okA := new(big.Rat).SetString(a)
	rb, okB := new(big.Rat).SetString(b)
	if !okA || !okB {
		return ""
	}
	if rb.Cmp(ra) > 0 {
		return b
	}
	return a
}
