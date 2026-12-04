package inference

import "context"

// DictationSampleRate is the engine's mono PCM16 sample rate, in samples per second.
const DictationSampleRate = 24_000

// Bound the result before it travels through the desktop voice host.
const maxDictationTranscriptBytes = 64 << 10

// TranscribeDictation recognizes one released take with the selected model.
// It delivers the result before settling usage because the desktop is waiting
// to insert text. The caller owns one bounded worker until settlement ends.
func (g *Gateway) TranscribeDictation(
	ctx context.Context, owner Owner, model string, pcm []byte, language string, deliver func(string, error),
) {
	if err := owner.validate(); err != nil {
		deliver("", err)
		return
	}
	ref, provider, err := g.route(model, func(p Provider) bool { return p.Dictation != nil })
	if err != nil {
		deliver("", err)
		return
	}

	m, err := g.begin(ctx, owner, OperationTranscribe, ref, model)
	if err != nil {
		deliver("", err)
		return
	}
	defer m.release()
	text, usage, err := recognizePCM(m.ctx, provider.Dictation, ref.Model, pcm, language)
	if err != nil {
		failure := g.failure(ref, err)
		deliver("", failure)
		m.fail(failure, "", ref.Model, false)
		return
	}
	usage.Add(MeterInputAudioMS, UnitMillisecond, int64(len(pcm))*1000/(2*DictationSampleRate), "")
	if len(text) > maxDictationTranscriptBytes {
		failure := &Error{Kind: KindBadResponse, Provider: ref.Provider}
		deliver("", failure)
		cost := CostUnknown
		if imageUSD.MatchString(usage.Cost) {
			cost = CostReported
		}
		m.finish(Outcome{Status: OutcomeError, Cost: cost, ModelResolved: ref.Model,
			Usage: usage, ErrorCode: string(failure.Kind)})
		return
	}
	deliver(text, nil)
	m.succeed("", ref.Model, usage)
}

func recognizePCM(
	ctx context.Context, provider PCMTranscriber, model string, pcm []byte, language string,
) (text string, usage Usage, err error) {
	defer func() {
		if recover() != nil {
			err = &Error{Kind: KindInternal}
		}
	}()
	if err := ctx.Err(); err != nil {
		return "", Usage{}, err
	}
	return provider.TranscribePCM(ctx, model, pcm, language)
}
