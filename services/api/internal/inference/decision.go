package inference

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"sort"
	"strings"
)

// Decider answers typed questions about a state with probabilities instead of
// prose. TypeSafe's Jev is the first model behind it.
type Decider interface {
	Decide(ctx context.Context, request DecisionRequest) (DecisionResponse, error)
}

// QuestionType is a Decisions primitive.
type QuestionType string

const (
	// QuestionChoice picks one of several labels.
	QuestionChoice QuestionType = "choice"
	// QuestionNoul returns the probability that a condition holds.
	QuestionNoul QuestionType = "noul"
	// QuestionScore places the state on an ordered scale.
	QuestionScore QuestionType = "score"
)

// Bounds keep one request inside a single fast model call.
const (
	MaxQuestions      = 16
	maxQuestionKey    = 64
	maxChoiceLabels   = 32
	maxScoreLevels    = 10
	minChoiceLabels   = 2
	minScoreLevels    = 2
	noulCriteriaCount = 2
)

// DecisionRequest asks one or more typed questions about State.
type DecisionRequest struct {
	Model     string              `json:"model"`
	State     Content             `json:"state"`
	Questions map[string]Question `json:"questions"`
}

// Question is one typed question. Criteria shape depends on Type: labels for
// choice, optional "true"/"false" descriptions for noul, levels for score.
type Question struct {
	Type         QuestionType `json:"type"`
	Instructions Content      `json:"instructions"`
	Criteria     Criteria     `json:"criteria,omitzero"`
}

// Criteria is either a label map (JSON object) or an ordered level list (JSON
// array). Exactly one side is populated after decoding.
type Criteria struct {
	Labels map[string]Content
	Levels []Content
}

func (c Criteria) IsZero() bool { return len(c.Labels) == 0 && len(c.Levels) == 0 }

func (c Criteria) MarshalJSON() ([]byte, error) {
	switch {
	case len(c.Levels) > 0:
		return json.Marshal(c.Levels)
	case len(c.Labels) > 0:
		return json.Marshal(c.Labels)
	default:
		return []byte("null"), nil
	}
}

func (c *Criteria) UnmarshalJSON(data []byte) error {
	trimmed := bytes.TrimSpace(data)
	switch {
	case bytes.Equal(trimmed, []byte("null")):
		*c = Criteria{}
		return nil
	case len(trimmed) > 0 && trimmed[0] == '[':
		*c = Criteria{}
		return json.Unmarshal(trimmed, &c.Levels)
	case len(trimmed) > 0 && trimmed[0] == '{':
		*c = Criteria{}
		return json.Unmarshal(trimmed, &c.Labels)
	default:
		return errors.New("criteria must be an object or an array")
	}
}

// DecisionResponse carries one Answer per question key.
type DecisionResponse struct {
	ID      string            `json:"id"`
	Model   string            `json:"model"`
	Answers map[string]Answer `json:"answers"`
	Usage   Usage             `json:"usage"`
}

// Answer is a typed result. Which fields are set depends on Type.
type Answer struct {
	Type          QuestionType       `json:"type"`
	Choice        string             `json:"choice,omitempty"`
	Noul          *float64           `json:"noul,omitempty"`
	Score         *float64           `json:"score,omitempty"`
	Confidence    *float64           `json:"confidence,omitempty"`
	Probabilities map[string]float64 `json:"probabilities,omitempty"`
	Legend        map[string]Content `json:"legend,omitempty"`
}

// Validate checks the request against the Decisions contract before any
// provider is paid to reject it.
func (r DecisionRequest) Validate() error {
	if r.State.empty() {
		return invalid("state is required")
	}
	if len(r.Questions) == 0 {
		return invalid("at least one question is required")
	}
	if len(r.Questions) > MaxQuestions {
		return invalid("at most %d questions are allowed", MaxQuestions)
	}
	keys := make([]string, 0, len(r.Questions))
	for key := range r.Questions {
		keys = append(keys, key)
	}
	sort.Strings(keys) // deterministic: the same bad request reports the same error
	for _, key := range keys {
		if !validQuestionKey(key) {
			return invalid("question keys must be 1-%d letters, digits, '_' or '-'", maxQuestionKey)
		}
		if err := r.Questions[key].validate(key); err != nil {
			return err
		}
	}
	return nil
}

func (q Question) validate(key string) error {
	if q.Instructions.empty() {
		return invalid("questions.%s.instructions is required", key)
	}
	switch q.Type {
	case QuestionChoice:
		if len(q.Criteria.Levels) > 0 || len(q.Criteria.Labels) < minChoiceLabels || len(q.Criteria.Labels) > maxChoiceLabels {
			return invalid("questions.%s.criteria must be an object with %d-%d labels", key, minChoiceLabels, maxChoiceLabels)
		}
		for label := range q.Criteria.Labels {
			if strings.TrimSpace(label) == "" {
				return invalid("questions.%s.criteria labels must not be blank", key)
			}
		}
	case QuestionNoul:
		if len(q.Criteria.Levels) > 0 {
			return invalid("questions.%s.criteria must be an object with true and false", key)
		}
		if len(q.Criteria.Labels) > 0 && (len(q.Criteria.Labels) != noulCriteriaCount ||
			q.Criteria.Labels["true"].empty() || q.Criteria.Labels["false"].empty()) {
			return invalid("questions.%s.criteria must be an object with true and false", key)
		}
	case QuestionScore:
		if len(q.Criteria.Labels) > 0 || len(q.Criteria.Levels) < minScoreLevels || len(q.Criteria.Levels) > maxScoreLevels {
			return invalid("questions.%s.criteria must be an array of %d-%d levels", key, minScoreLevels, maxScoreLevels)
		}
		for _, level := range q.Criteria.Levels {
			if level.empty() {
				return invalid("questions.%s.criteria levels must not be blank", key)
			}
		}
	default:
		return invalid("questions.%s.type must be choice, noul, or score", key)
	}
	return nil
}

func validQuestionKey(key string) bool {
	if key == "" || len(key) > maxQuestionKey {
		return false
	}
	for _, r := range key {
		if !(r == '_' || r == '-' || r >= '0' && r <= '9' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z') {
			return false
		}
	}
	return true
}
