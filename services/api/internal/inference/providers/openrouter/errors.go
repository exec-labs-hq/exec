package openrouter

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/url"
	"strings"

	"github.com/OpenRouterTeam/go-sdk/models/sdkerrors"
	"github.com/exec/api/internal/inference"
)

// maxUpstreamMessage bounds provider text kept for server logs.
const maxUpstreamMessage = 256

// toError translates any SDK or transport error into *inference.Error.
//
// Provider-authored text is kept only in Upstream (server logs). The SDK's own
// Error() embeds the full response body, so an SDK error is never kept as the
// cause; only local causes (context, network, decoding) are.
func toError(err error, meta *responseMeta) error {
	if err == nil {
		return nil
	}
	var existing *inference.Error
	if errors.As(err, &existing) {
		return existing
	}
	result := &inference.Error{Provider: Name}
	switch status, message, ok := upstreamStatus(err); {
	case errors.Is(err, context.Canceled):
		result.Kind, result.Err = inference.KindCanceled, err
	case errors.Is(err, context.DeadlineExceeded):
		result.Kind, result.Err = inference.KindTimeout, err
	case ok:
		result.Kind = inference.KindForStatus(status)
		result.Status = status
		result.Upstream = truncate(message, maxUpstreamMessage)
	case isNetwork(err):
		result.Kind, result.Err = inference.KindNetwork, err
	case isDecode(err):
		result.Kind, result.Err = inference.KindBadResponse, err
	default:
		result.Kind, result.Err = inference.KindInternal, err
	}
	if meta != nil {
		result.RetryAfter = meta.retryAfter
	}
	return result
}

// upstreamStatus maps every typed SDK error to its HTTP status, then falls back
// to the generic APIError for any 4xx/5xx the SDK has no type for.
func upstreamStatus(err error) (int, string, bool) {
	var (
		badRequest          *sdkerrors.BadRequestResponseError
		unauthorized        *sdkerrors.UnauthorizedResponseError
		paymentRequired     *sdkerrors.PaymentRequiredResponseError
		forbidden           *sdkerrors.ForbiddenResponseError
		notFound            *sdkerrors.NotFoundResponseError
		requestTimeout      *sdkerrors.RequestTimeoutResponseError
		conflict            *sdkerrors.ConflictResponseError
		gone                *sdkerrors.GoneResponseError
		payloadTooLarge     *sdkerrors.PayloadTooLargeResponseError
		unprocessable       *sdkerrors.UnprocessableEntityResponseError
		tooManyRequests     *sdkerrors.TooManyRequestsResponseError
		internalServer      *sdkerrors.InternalServerResponseError
		badGateway          *sdkerrors.BadGatewayResponseError
		serviceUnavailable  *sdkerrors.ServiceUnavailableResponseError
		gatewayTimeout      *sdkerrors.GatewayTimeoutResponseError
		edgeNetworkTimeout  *sdkerrors.EdgeNetworkTimeoutResponseError
		providerOverloaded  *sdkerrors.ProviderOverloadedResponseError
		unclassifiedFailure *sdkerrors.APIError
	)
	switch {
	case errors.As(err, &badRequest):
		return 400, badRequest.Error_.Message, true
	case errors.As(err, &unauthorized):
		return 401, unauthorized.Error_.Message, true
	case errors.As(err, &paymentRequired):
		return 402, paymentRequired.Error_.Message, true
	case errors.As(err, &forbidden):
		return 403, forbidden.Error_.Message, true
	case errors.As(err, &notFound):
		return 404, notFound.Error_.Message, true
	case errors.As(err, &requestTimeout):
		return 408, requestTimeout.Error_.Message, true
	case errors.As(err, &conflict):
		return 409, conflict.Error_.Message, true
	case errors.As(err, &gone):
		return 410, gone.Error_.Message, true
	case errors.As(err, &payloadTooLarge):
		return 413, payloadTooLarge.Error_.Message, true
	case errors.As(err, &unprocessable):
		return 422, unprocessable.Error_.Message, true
	case errors.As(err, &tooManyRequests):
		return 429, tooManyRequests.Error_.Message, true
	case errors.As(err, &internalServer):
		return 500, internalServer.Error_.Message, true
	case errors.As(err, &badGateway):
		return 502, badGateway.Error_.Message, true
	case errors.As(err, &serviceUnavailable):
		return 503, serviceUnavailable.Error_.Message, true
	case errors.As(err, &gatewayTimeout):
		return 504, gatewayTimeout.Error_.Message, true
	case errors.As(err, &edgeNetworkTimeout):
		return 524, edgeNetworkTimeout.Error_.Message, true
	case errors.As(err, &providerOverloaded):
		return 529, providerOverloaded.Error_.Message, true
	case errors.As(err, &unclassifiedFailure):
		// APIError.Body is raw provider output; only the SDK's summary is kept.
		return unclassifiedFailure.StatusCode, unclassifiedFailure.Message, true
	}
	return 0, "", false
}

func isNetwork(err error) bool {
	var netErr net.Error
	var urlErr *url.Error
	return errors.As(err, &netErr) || errors.As(err, &urlErr) ||
		errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.EOF)
}

func isDecode(err error) bool {
	var syntax *json.SyntaxError
	var typeErr *json.UnmarshalTypeError
	return errors.As(err, &syntax) || errors.As(err, &typeErr)
}

func truncate(value string, limit int) string {
	if len(value) <= limit {
		return value
	}
	return strings.ToValidUTF8(value[:limit], "")
}
