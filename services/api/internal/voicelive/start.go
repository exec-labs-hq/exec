package voicelive

import (
	"encoding/json"
	"errors"
	"regexp"
	"slices"
)

// The start frame is the only place a caller can influence the upstream session, so it is rebuilt
// from an allowlist instead of forwarded. Anything the caller sends beyond these fields is dropped,
// and the model and voice are checked against server configuration.
const (
	maxInstructionBytes = 16 << 10
	sampleRate          = 24_000

	maxTools           = 12
	maxToolDescription = 4 << 10
	maxToolSchemaBytes = 16 << 10
	maxToolOutputBytes = 16 << 10
	maxCallIDBytes     = 128
)

var toolName = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)

var errStart = errors.New("the first message must be a valid session.start")

type startRequest struct {
	Type    string `json:"type"`
	Session struct {
		Model        string      `json:"model"`
		Instructions string      `json:"instructions"`
		Tools        []startTool `json:"tools"`
		Audio        struct {
			Output struct {
				Voice string `json:"voice"`
			} `json:"output"`
		} `json:"audio"`
		Delegation struct {
			Responses struct {
				Instructions string      `json:"instructions"`
				Tools        []startTool `json:"tools"`
			} `json:"responses"`
		} `json:"delegation"`
	} `json:"session"`
}

type startTool struct {
	Type        string          `json:"type"`
	Name        string          `json:"name"`
	Description string          `json:"description"`
	Parameters  json.RawMessage `json:"parameters"`
}

// rebuildTools checks the caller's function tools and rebuilds each from the allowlisted fields.
func rebuildTools(tools []startTool) ([]map[string]any, error) {
	rebuilt := make([]map[string]any, 0, len(tools))
	for _, tool := range tools {
		if tool.Type != "" && tool.Type != "function" {
			return nil, errors.New("only function tools are available")
		}
		if !toolName.MatchString(tool.Name) || len(tool.Description) > maxToolDescription {
			return nil, errors.New("a tool is not valid")
		}
		var schema map[string]any
		if len(tool.Parameters) > maxToolSchemaBytes || json.Unmarshal(tool.Parameters, &schema) != nil || schema == nil {
			return nil, errors.New("a tool schema is not valid")
		}
		rebuilt = append(rebuilt, map[string]any{
			"type": "function", "name": tool.Name, "description": tool.Description, "parameters": schema,
		})
	}
	return rebuilt, nil
}

// clientEvents are the only events a caller may send after the start. Everything the voice model
// can be told about a delegation, plus audio and the call controls; nothing that reconfigures it.
var clientEvents = []string{
	"session.input_audio.append",
	"session.input_audio.mute",
	"session.input_audio.unmute",
	"session.input_audio.speech_started",
	"session.input_audio.speech_stopped",
	"session.input_image.append",
	"session.thinking.append",
	"session.commentary.append",
	"session.status.append",
	"session.instructions.append",
	"response.item.create",
	"response.create",
	"session.close",
}

func allowedClientEvent(raw []byte) bool {
	var frame struct {
		Type string `json:"type"`
		Item struct {
			Type   string `json:"type"`
			CallID string `json:"call_id"`
			Output string `json:"output"`
		} `json:"item"`
	}
	if json.Unmarshal(raw, &frame) != nil || !slices.Contains(clientEvents, frame.Type) {
		return false
	}
	// The only thing a caller may add to the delegate model's conversation is the result of a
	// function it called. A message here would let a caller put words in the delegate's mouth.
	if frame.Type == "response.item.create" {
		item := frame.Item
		return item.Type == "function_call_output" && item.CallID != "" &&
			len(item.CallID) <= maxCallIDBytes && len(item.Output) <= maxToolOutputBytes
	}
	return true
}
