package inference

import (
	"bytes"
	"encoding/json"
	"errors"
	"strings"
)

// Content is decision state or guidance. The Decisions contract accepts a
// plain string, a JSON object, or a JSON array and nothing else, so Content
// admits exactly those three shapes and rejects numbers and booleans at decode.
// JSON null decodes to the zero Content, which validation then treats as absent.
type Content struct {
	value any // string | map[string]any | []any | nil; numbers inside are json.Number
}

var errContentShape = errors.New("must be a string, object, or array")

// Text is Content holding a plain string.
func Text(value string) Content { return Content{value: value} }

// Object is Content holding a JSON object.
func Object(value map[string]any) Content {
	if value == nil {
		return Content{}
	}
	return Content{value: value}
}

// List is Content holding a JSON array.
func List(value []any) Content {
	if value == nil {
		return Content{}
	}
	return Content{value: value}
}

// IsZero reports whether the Content is absent.
func (c Content) IsZero() bool { return c.value == nil }

// AsText returns the string form and whether the Content is a string.
func (c Content) AsText() (string, bool) {
	value, ok := c.value.(string)
	return value, ok
}

// AsObject returns the object form and whether the Content is an object.
func (c Content) AsObject() (map[string]any, bool) {
	value, ok := c.value.(map[string]any)
	return value, ok
}

// AsList returns the array form and whether the Content is an array.
func (c Content) AsList() ([]any, bool) {
	value, ok := c.value.([]any)
	return value, ok
}

// empty reports whether the Content carries no usable information.
func (c Content) empty() bool {
	switch value := c.value.(type) {
	case string:
		return strings.TrimSpace(value) == ""
	case map[string]any:
		return len(value) == 0
	case []any:
		return len(value) == 0
	default:
		return true
	}
}

func (c Content) MarshalJSON() ([]byte, error) {
	if c.value == nil {
		return []byte("null"), nil
	}
	return json.Marshal(c.value)
}

// UnmarshalJSON keeps numbers as json.Number, so an ID or amount inside
// state reaches the provider digit for digit instead of through float64.
func (c *Content) UnmarshalJSON(data []byte) error {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	var decoded any
	if err := decoder.Decode(&decoded); err != nil {
		return err
	}
	switch value := decoded.(type) {
	case nil:
		*c = Content{}
	case string, map[string]any, []any:
		*c = Content{value: value}
	default:
		return errContentShape
	}
	return nil
}
