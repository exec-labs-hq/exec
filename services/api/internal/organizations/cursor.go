package organizations

import (
	"encoding/base64"
	"errors"
	"strconv"
	"strings"
	"time"
)

// ErrCursorInvalid is returned for a malformed page cursor.
var ErrCursorInvalid = errors.New("cursor_invalid")

// Cursor is an opaque keyset position. Growing collections never use offset
// pagination, which would scan linearly and skip or repeat rows under
// concurrent writes.
type Cursor struct {
	CreatedAt time.Time
	ID        string
}

// Encode renders a cursor as an opaque client token. The encoding is not a
// security boundary: every query is independently scoped to the verified active
// organization, so a forged cursor can only reposition within data the caller
// may already read.
func (c Cursor) Encode() string {
	if c.ID == "" {
		return ""
	}
	raw := strconv.FormatInt(c.CreatedAt.UTC().UnixMicro(), 10) + "|" + c.ID
	return base64.RawURLEncoding.EncodeToString([]byte(raw))
}

// DecodeCursor parses a client token. An empty token means "first page".
func DecodeCursor(token string) (*Cursor, error) {
	if strings.TrimSpace(token) == "" {
		return nil, nil
	}
	if len(token) > 512 {
		return nil, ErrCursorInvalid
	}
	decoded, err := base64.RawURLEncoding.DecodeString(token)
	if err != nil {
		return nil, ErrCursorInvalid
	}
	micros, id, found := strings.Cut(string(decoded), "|")
	if !found || id == "" || len(id) > 255 {
		return nil, ErrCursorInvalid
	}
	value, err := strconv.ParseInt(micros, 10, 64)
	if err != nil {
		return nil, ErrCursorInvalid
	}
	return &Cursor{CreatedAt: time.UnixMicro(value).UTC(), ID: id}, nil
}

// Page is a bounded slice of a collection plus the token for the next page.
type Page[T any] struct {
	Items      []T
	NextCursor string
}
