package dictation

import (
	"context"
	"time"

	"github.com/exec/api/internal/inference"
)

// OpenRouterModel is the OSS on-release dictation model.
const OpenRouterModel = "google/gemini-3.5-transcribe"

// batchSlackPerAudioSecond is the extra wait a batch request earns for each second of speech: a
// 2 minute take takes the provider far longer to transcribe than a 3 second one, so one fixed
// limit would either cut long takes off or make short failures slow. The desktop backstop in
// dictationClient.ts uses the same ratio and must stay above this limit.
const batchSlackPerAudioSecond = 0.5

// batchTimeout is how long, counted from release, the provider has to answer for audioBytes of speech.
func (s *session) batchTimeout(audioBytes int) time.Duration {
	speech := time.Duration(audioBytes) * time.Second / bytesPerSecond
	return s.cfg.FinalTimeout + time.Duration(float64(speech)*batchSlackPerAudioSecond)
}

type batchResult struct {
	take *take
	text string
	err  error
}

func (s *session) releaseBatch(ctx context.Context) {
	if len(s.take.pcm) == 0 {
		s.finish(ctx, "", "")
		return
	}
	s.final.Reset(s.batchTimeout(s.take.audioBytes))
	s.startBatch(ctx)
}

func (s *session) startBatch(ctx context.Context) {
	t := s.take
	// A prior request may still be settling. A new released take waits within
	// its own deadline, so there is at most one provider worker per socket.
	if s.batch != nil || t == nil || !t.finishing || len(t.pcm) == 0 || ctx.Err() != nil {
		return
	}
	ctx, t.batchStop = context.WithDeadline(ctx, t.releasedAt.Add(s.batchTimeout(t.audioBytes)))
	pcm := t.pcm
	t.pcm = nil
	done := make(chan batchResult, 1)
	s.batch = done
	go func() {
		defer close(done)
		if ctx.Err() != nil {
			return
		}
		started := time.Now()
		s.cfg.TranscribePCM(ctx, s.userID, pcm, s.lang, func(text string, err error) {
			// Neither vendor failures nor the transcript are safe log fields.
			if err != nil {
				s.cfg.Logger.WarnContext(ctx, "oss dictation transcription did not complete",
					"provider", "openrouter", "duration_ms", time.Since(started).Milliseconds(),
					"error_kind", inference.AsError(err).Kind)
				text = ""
			} else {
				s.cfg.Logger.DebugContext(ctx, "oss dictation transcription completed",
					"provider", "openrouter", "duration_ms", time.Since(started).Milliseconds())
			}
			done <- batchResult{take: t, text: text, err: err}
		})
	}()
}

func (s *session) onBatch(ctx context.Context, result batchResult) {
	if s.take != result.take {
		return
	}
	if ctx.Err() != nil {
		s.finish(ctx, outcomeGone, "")
		return
	}
	if result.err != nil {
		switch inference.AsError(result.err).Kind {
		case inference.KindTimeout:
			s.finish(ctx, outcomeTimeout, codeTimeout)
		case inference.KindProviderCredentials, inference.KindOutOfCredits:
			// The only failure the person can fix, so it is the only one worded differently.
			s.finish(ctx, outcomeUpstream, codeKeyRejected)
		default:
			s.finish(ctx, outcomeUpstream, codeUpstream)
		}
		return
	}
	s.take.text.WriteString(result.text)
	s.finish(ctx, "", "")
}
