// Package keyset owns the one page cursor this service uses.
//
// Growing collections are never paginated by offset, which rescans linearly and
// skips or repeats rows the moment somebody writes during the walk. Every list
// endpoint instead orders by (timestamp, id) and resumes from the last row it
// returned, which is stable under concurrent writes and costs one index seek.
package keyset

import (
	"encoding/base64"
	"errors"
	"strconv"
	"strings"
	"time"
)

// ErrInvalid reports a malformed page cursor.
var ErrInvalid = errors.New("cursor_invalid")

// maxTokenLength bounds a client-supplied cursor. A cursor is an opaque token we
// issued; anything materially longer than one is not a resumption attempt.
const maxTokenLength = 512

// Cursor is an opaque keyset position: the sort timestamp of the last row
// returned, plus its id to break ties deterministically.
//
// The encoding is not a security boundary. Every query is independently scoped
// to the verified caller and organization, so a forged cursor can only
// reposition within rows that caller could already read.
type Cursor struct {
	// At is the value of whichever timestamp column the query sorts by. It is
	// deliberately not named after one column: different indexes sort by
	// created_at or updated_at, and the cursor does not care which.
	At time.Time
	ID string
}

// Encode renders a cursor as a client token. A zero cursor encodes as the empty
// token, which every list treats as "first page".
func (c Cursor) Encode() string {
	if c.ID == "" {
		return ""
	}
	raw := strconv.FormatInt(c.At.UTC().UnixMicro(), 10) + "|" + c.ID
	return base64.RawURLEncoding.EncodeToString([]byte(raw))
}

// Decode parses a client token. An empty token means "first page" and returns a
// nil cursor with no error, so callers do not have to special-case it twice.
func Decode(token string) (*Cursor, error) {
	if strings.TrimSpace(token) == "" {
		return nil, nil
	}
	if len(token) > maxTokenLength {
		return nil, ErrInvalid
	}
	decoded, err := base64.RawURLEncoding.DecodeString(token)
	if err != nil {
		return nil, ErrInvalid
	}
	micros, id, found := strings.Cut(string(decoded), "|")
	if !found || id == "" || len(id) > 255 {
		return nil, ErrInvalid
	}
	value, err := strconv.ParseInt(micros, 10, 64)
	if err != nil {
		return nil, ErrInvalid
	}
	return &Cursor{At: time.UnixMicro(value).UTC(), ID: id}, nil
}

// Page is a bounded slice of a collection plus the token for the next page. An
// empty NextCursor means the caller has reached the end.
type Page[T any] struct {
	Items      []T
	NextCursor string
}

// Limit clamps a client-requested page size into the range a list will serve.
func Limit(requested, fallback, max int) int {
	if requested <= 0 || requested > max {
		return fallback
	}
	return requested
}
