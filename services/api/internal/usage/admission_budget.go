package usage

import (
	"errors"
	"math/big"
)

// Budget arithmetic runs while the database's per-user lock is held. Rational
// decimals preserve the ledger's precision without floating-point rounding.
func budgetExceeded(exposure, estimate, budget string) (bool, error) {
	if budget == "" {
		return false, nil
	}
	spent, ok := new(big.Rat).SetString(exposure)
	if !ok {
		return false, errors.New("invalid budget exposure")
	}
	limit, ok := new(big.Rat).SetString(budget)
	if !ok || limit.Sign() < 0 {
		return false, errors.New("invalid budget limit")
	}
	reservation := new(big.Rat)
	if estimate != "" {
		var ok bool
		reservation, ok = new(big.Rat).SetString(estimate)
		if !ok || reservation.Sign() < 0 {
			return false, errors.New("invalid budget reservation")
		}
	}
	projected := new(big.Rat).Add(spent, reservation)
	if reservation.Sign() > 0 {
		return projected.Cmp(limit) > 0, nil
	}
	return projected.Cmp(limit) >= 0, nil
}
