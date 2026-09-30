package openrouter

import (
	"context"
	"errors"

	sdk "github.com/OpenRouterTeam/go-sdk"
	"github.com/OpenRouterTeam/go-sdk/models/components"
	"github.com/OpenRouterTeam/go-sdk/models/operations"
	"github.com/exec/api/internal/inference"
)

var errEmptyContent = errors.New("content is empty")

// Decide calls the Decisions API (POST /api/alpha/decisions).
func (c *Client) Decide(ctx context.Context, request inference.DecisionRequest) (inference.DecisionResponse, error) {
	body, err := decisionRequest(request)
	if err != nil {
		return inference.DecisionResponse{}, &inference.Error{
			Kind: inference.KindInvalidRequest, Provider: Name, Detail: "the decision request could not be encoded",
		}
	}
	ctx, meta := withMeta(ctx)
	// The Decisions operation has its own server list in the SDK and ignores
	// the client-wide server URL, so the origin is passed per call.
	response, err := c.sdk.Alpha.Decisions.Create(ctx, body, operations.WithServerURL(c.baseURL))
	if err != nil {
		return inference.DecisionResponse{}, toError(err, meta)
	}
	if response == nil {
		return inference.DecisionResponse{}, &inference.Error{Kind: inference.KindBadResponse, Provider: Name}
	}
	return decisionResponse(response), nil
}

func decisionRequest(request inference.DecisionRequest) (components.DecisionsRequest, error) {
	state, err := union(request.State, components.CreateStateStr, components.CreateStateMapOfAny, components.CreateStateArrayOfAny)
	if err != nil {
		return components.DecisionsRequest{}, err
	}
	questions := make(map[string]components.Questions, len(request.Questions))
	for key, question := range request.Questions {
		converted, err := decisionQuestion(question)
		if err != nil {
			return components.DecisionsRequest{}, err
		}
		questions[key] = converted
	}
	return components.DecisionsRequest{Model: request.Model, State: state, Questions: questions}, nil
}

func decisionQuestion(question inference.Question) (components.Questions, error) {
	switch question.Type {
	case inference.QuestionChoice:
		instructions, err := union(question.Instructions, components.CreateDecisionsChoiceQuestionInstructionsStr,
			components.CreateDecisionsChoiceQuestionInstructionsMapOfAny, components.CreateDecisionsChoiceQuestionInstructionsArrayOfAny)
		if err != nil {
			return components.Questions{}, err
		}
		criteria := make(map[string]*components.Criteria, len(question.Criteria.Labels))
		for label, description := range question.Criteria.Labels {
			if description.IsZero() {
				criteria[label] = nil // a label with no description is valid
				continue
			}
			value, err := union(description, components.CreateCriteriaStr, components.CreateCriteriaMapOfAny, components.CreateCriteriaArrayOfAny)
			if err != nil {
				return components.Questions{}, err
			}
			criteria[label] = sdk.Pointer(value)
		}
		return components.CreateQuestionsChoice(components.DecisionsChoiceQuestion{
			Type: components.DecisionsChoiceQuestionTypeChoice, Instructions: instructions, Criteria: criteria,
		}), nil
	case inference.QuestionNoul:
		instructions, err := union(question.Instructions, components.CreateDecisionsNoulQuestionInstructionsStr,
			components.CreateDecisionsNoulQuestionInstructionsMapOfAny, components.CreateDecisionsNoulQuestionInstructionsArrayOfAny)
		if err != nil {
			return components.Questions{}, err
		}
		noul := components.DecisionsNoulQuestion{Type: components.DecisionsNoulQuestionTypeNoul, Instructions: instructions}
		if len(question.Criteria.Labels) > 0 {
			yes, err := union(question.Criteria.Labels["true"], components.CreateTrueStr, components.CreateTrueMapOfAny, components.CreateTrueArrayOfAny)
			if err != nil {
				return components.Questions{}, err
			}
			no, err := union(question.Criteria.Labels["false"], components.CreateFalseStr, components.CreateFalseMapOfAny, components.CreateFalseArrayOfAny)
			if err != nil {
				return components.Questions{}, err
			}
			noul.Criteria = &components.DecisionsNoulQuestionCriteria{True: yes, False: no}
		}
		return components.CreateQuestionsNoul(noul), nil
	case inference.QuestionScore:
		instructions, err := union(question.Instructions, components.CreateDecisionsScoreQuestionInstructionsStr,
			components.CreateDecisionsScoreQuestionInstructionsMapOfAny, components.CreateDecisionsScoreQuestionInstructionsArrayOfAny)
		if err != nil {
			return components.Questions{}, err
		}
		levels := make([]components.Criterion, 0, len(question.Criteria.Levels))
		for _, level := range question.Criteria.Levels {
			value, err := union(level, components.CreateCriterionStr, components.CreateCriterionMapOfAny, components.CreateCriterionArrayOfAny)
			if err != nil {
				return components.Questions{}, err
			}
			levels = append(levels, value)
		}
		return components.CreateQuestionsScore(components.DecisionsScoreQuestion{
			Type: components.DecisionsScoreQuestionTypeScore, Instructions: instructions, Criteria: levels,
		}), nil
	default:
		return components.Questions{}, errors.New("unknown question type")
	}
}

// union converts Content into one of the SDK's string|object|array unions.
func union[T any](content inference.Content, text func(string) T, object func(map[string]any) T, list func([]any) T) (T, error) {
	if value, ok := content.AsText(); ok {
		return text(value), nil
	}
	if value, ok := content.AsObject(); ok {
		return object(value), nil
	}
	if value, ok := content.AsList(); ok {
		return list(value), nil
	}
	var zero T
	return zero, errEmptyContent
}

func decisionResponse(response *components.DecisionsResponse) inference.DecisionResponse {
	out := inference.DecisionResponse{
		Model:   response.Model,
		Answers: make(map[string]inference.Answer, len(response.Answers)),
		Usage:   inference.Usage{Cost: money(response.Usage.Cost), Raw: rawUsage(response.Usage)},
	}
	out.Usage.Add(inference.MeterInputTokens, inference.UnitToken, response.Usage.InputTokens, "")
	out.Usage.Add(inference.MeterOutputTokens, inference.UnitToken, response.Usage.OutputTokens, "")
	if response.ID != nil {
		out.ID = *response.ID
	}
	for key, answer := range response.Answers {
		out.Answers[key] = decisionAnswer(answer)
	}
	return out
}

func decisionAnswer(answer components.Answers) inference.Answer {
	switch {
	case answer.DecisionsChoiceAnswer != nil:
		a := answer.DecisionsChoiceAnswer
		return inference.Answer{Type: inference.QuestionChoice, Choice: a.Choice, Confidence: a.Confidence, Probabilities: a.Probabilities}
	case answer.DecisionsNoulAnswer != nil:
		return inference.Answer{Type: inference.QuestionNoul, Noul: sdk.Pointer(answer.DecisionsNoulAnswer.Noul)}
	case answer.DecisionsScoreAnswer != nil:
		a := answer.DecisionsScoreAnswer
		return inference.Answer{
			Type: inference.QuestionScore, Score: sdk.Pointer(a.Score), Confidence: a.Confidence,
			Probabilities: a.Probabilities, Legend: legend(a.Legend),
		}
	default:
		// A primitive newer than this adapter. Surface the type, not a failure.
		return inference.Answer{Type: "unknown"}
	}
}

func legend(values map[string]components.Legend) map[string]inference.Content {
	if len(values) == 0 {
		return nil
	}
	out := make(map[string]inference.Content, len(values))
	for key, value := range values {
		switch {
		case value.Str != nil:
			out[key] = inference.Text(*value.Str)
		case value.MapOfAny != nil:
			out[key] = inference.Object(value.MapOfAny)
		case value.ArrayOfAny != nil:
			out[key] = inference.List(value.ArrayOfAny)
		}
	}
	return out
}
