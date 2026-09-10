package organizations

import "github.com/exec/api/internal/keyset"

// Pagination for organization collections is the shared keyset cursor. These
// aliases keep the organization vocabulary at its own call sites while there is
// exactly one implementation of the encoding, so a cursor issued by one list can
// never be decoded differently by another.
type (
	Cursor      = keyset.Cursor
	Page[T any] = keyset.Page[T]
)

var (
	ErrCursorInvalid = keyset.ErrInvalid
	DecodeCursor     = keyset.Decode
)
