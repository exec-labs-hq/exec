// Package reliability defines the stable, user-safe failure contract shared by
// HTTP and streaming adapters. Internal causes must be logged separately and
// must not be copied into Message.
package reliability

// TerminalState is the exactly-once outcome of an owned operation.
type TerminalState string

const (
	Succeeded TerminalState = "succeeded"
	Failed    TerminalState = "failed"
	Cancelled TerminalState = "cancelled"
	TimedOut  TerminalState = "timed_out"
)

// Action is a safe recovery action understood by Exec clients.
type Action struct {
	Kind  string `json:"kind"`
	Label string `json:"label"`
}

// ServiceError is safe to serialize to a client.
type ServiceError struct {
	Code            string  `json:"code"`
	Message         string  `json:"message"`
	RequestID       string  `json:"request_id,omitempty"`
	OperationID     string  `json:"operation_id,omitempty"`
	Retryable       bool    `json:"retryable"`
	SuggestedAction *Action `json:"action,omitempty"`
}

// NewError constructs a user-safe error without reflecting an internal cause.
func NewError(code, message string, retryable bool) ServiceError {
	return ServiceError{Code: code, Message: message, Retryable: retryable}
}

// InternalError deliberately uses fixed copy so arbitrary error strings cannot
// cross the service boundary.
func InternalError() ServiceError {
	return NewError("internal", "The request could not be completed.", false)
}

// WithRequestID returns a copy correlated to a server request.
func (e ServiceError) WithRequestID(id string) ServiceError {
	e.RequestID = id
	return e
}

// WithAction returns a copy with an allowlisted client action.
func (e ServiceError) WithAction(kind, label string) ServiceError {
	e.SuggestedAction = &Action{Kind: kind, Label: label}
	return e
}
