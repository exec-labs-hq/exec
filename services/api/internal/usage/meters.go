package usage

import (
	"context"
	"regexp"

	"github.com/exec/api/internal/inference"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// These mirror the inference_usage and inference_requests constraints, so a
// value is checked before a transaction instead of aborting one.
var (
	meterName  = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)
	meterUnit  = regexp.MustCompile(`^[a-z][a-z0-9_]{0,31}$`)
	decimalUSD = regexp.MustCompile(`^[0-9]{1,12}(\.[0-9]{1,12})?$`)
)

// storableMeters keeps the meter lines the schema accepts. A line with a
// malformed name or unit, a negative quantity, or a repeated name is dropped;
// a malformed itemized cost is dropped from its line, which then reads as
// "not itemized". The dropped details are named for the log.
func storableMeters(meters []inference.Meter) (kept []inference.Meter, dropped []string) {
	seen := make(map[string]struct{}, len(meters))
	for _, meter := range meters {
		_, repeated := seen[meter.Name]
		if repeated || meter.Quantity < 0 || !meterName.MatchString(meter.Name) || !meterUnit.MatchString(string(meter.Unit)) {
			dropped = append(dropped, "meter "+storableText(meter.Name, 64))
			continue
		}
		if meter.Cost != "" && !decimalUSD.MatchString(meter.Cost) {
			meter.Cost = ""
			dropped = append(dropped, "meter "+meter.Name+" cost")
		}
		seen[meter.Name] = struct{}{}
		kept = append(kept, meter)
	}
	return kept, dropped
}

// insertMeters writes all meter lines of one request in a single statement.
// An empty itemized cost becomes NULL: not itemized, never a fake zero.
func insertMeters(ctx context.Context, tx pgx.Tx, requestID uuid.UUID, meters []inference.Meter) error {
	if len(meters) == 0 {
		return nil
	}
	names := make([]string, len(meters))
	units := make([]string, len(meters))
	quantities := make([]int64, len(meters))
	costs := make([]string, len(meters))
	for i, meter := range meters {
		names[i], units[i], quantities[i], costs[i] = meter.Name, string(meter.Unit), meter.Quantity, meter.Cost
	}
	_, err := tx.Exec(ctx, `
		INSERT INTO inference_usage (request_id, meter, unit, quantity, cost_usd)
		SELECT $1, m.meter, m.unit, m.quantity, NULLIF(m.cost_usd, '')::numeric
		FROM unnest($2::text[], $3::text[], $4::bigint[], $5::text[]) AS m(meter, unit, quantity, cost_usd)`,
		requestID, names, units, quantities, costs)
	return err
}
