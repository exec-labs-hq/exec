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
	maxAcknowledgeMS    = 800
	sampleRate          = 24_000

	// Function calling: the voice hands work to a delegate model that calls these functions. The
	// caller lists the functions; the server picks the delegate model, so a caller can never ask
	// for a more expensive one.
	maxTools            = 12
	maxToolDescription  = 4 << 10
	maxToolSchemaBytes  = 16 << 10
	maxToolOutputBytes  = 16 << 10
	maxCallIDBytes      = 128
	delegationResponses = "responses"
)

var toolName = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)

var errStart = errors.New("the first message must be a valid session.start")

type startRequest struct {
	Type    string `json:"type"`
	Session struct {
		Model        string `json:"model"`
		Instructions string `json:"instructions"`
		// Tools is read only by the Gemini provider; the OpenAI start ignores it.
		Tools []startTool `json:"tools"`
		Audio struct {
			Output struct {
				Voice string `json:"voice"`
			} `json:"output"`
		} `json:"audio"`
		Delegation struct {
			Type                   string `json:"type"`
			AcknowledgementDelayMS int    `json:"acknowledgement_delay_ms"`
			Responses              struct {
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

// delegation builds the delegation the upstream session is started with. Only the function-calling
// kind is ever passed on, and only as rebuilt function tools and bounded delegate instructions: no
// hosted tools (web search, code execution, MCP, shell), no choice of model, nothing but what is checked here.
func delegation(request startRequest, cfg Config) (map[string]any, error) {
	if request.Session.Delegation.Type != delegationResponses {
		delay := min(max(request.Session.Delegation.AcknowledgementDelayMS, 0), maxAcknowledgeMS)
		return map[string]any{"type": "client", "acknowledgement_delay_ms": delay}, nil
	}
	responses := request.Session.Delegation.Responses
	tools := responses.Tools
	if len(tools) > maxTools {
		return nil, errors.New("too many tools")
	}
	if len(responses.Instructions) > maxInstructionBytes {
		return nil, errors.New("the delegate instructions are too long")
	}
	rebuilt, err := rebuildTools(tools)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"type": delegationResponses,
		"responses": map[string]any{
			"model": cfg.DelegateModel, "tools": rebuilt, "tool_choice": "auto",
			// The delegate's own rules: route each request to a function, never answer it itself.
			"instructions": responses.Instructions,
		},
	}, nil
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

// sanitizeStart validates the caller's start frame and returns the frame to send upstream.
func sanitizeStart(raw []byte, cfg Config) ([]byte, error) {
	var request startRequest
	if err := json.Unmarshal(raw, &request); err != nil || request.Type != "session.start" {
		return nil, errStart
	}
	session := request.Session
	if session.Model != "" && session.Model != cfg.Model {
		return nil, errors.New("that voice model is not available")
	}
	voice := session.Audio.Output.Voice
	if voice != "" && !slices.Contains(cfg.AllowedVoices, voice) {
		return nil, errors.New("that voice is not available")
	}
	if len(session.Instructions) > maxInstructionBytes {
		return nil, errors.New("the instructions are too long")
	}
	delegated, err := delegation(request, cfg)
	if err != nil {
		return nil, err
	}

	audio := map[string]any{"format": map[string]any{"type": "audio/pcm", "rate": sampleRate}}
	if voice != "" {
		audio["output"] = map[string]any{"voice": voice}
	}
	return json.Marshal(map[string]any{
		"type": "session.start",
		"session": map[string]any{
			"model":        cfg.Model,
			"instructions": session.Instructions,
			"audio":        audio,
			"delegation":   delegated,
		},
	})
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

// presenceEvent reports the events only the Gemini session uses: the client's voice-detector events,
// the progress note it says in its own words, and the drawn-on picture.
func presenceEvent(raw []byte) bool {
	var frame struct {
		Type string `json:"type"`
	}
	_ = json.Unmarshal(raw, &frame)
	return frame.Type == "session.input_audio.speech_started" || frame.Type == "session.input_audio.speech_stopped" ||
		frame.Type == "session.status.append" ||
		frame.Type == "session.input_image.append"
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
