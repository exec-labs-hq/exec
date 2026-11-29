package dictation

import (
	"errors"
	"reflect"
	"testing"
	"time"
)

func TestTakeStreamsAudioAndDeliversOneFinalTranscript(t *testing.T) {
	r := newRig(t, nil, "")
	got := r.speak("t1")
	if got.Type != frameFinal || got.Take != "t1" || got.Text != "send the invoice to Rahul." {
		t.Fatalf("final = %+v", got)
	}
	conns, frames := r.google.snapshot()
	if want := []string{"start", "audio", "end"}; !reflect.DeepEqual(frames, want) || conns != 1 {
		t.Fatalf("frames %v on %d connections, want %v on 1", frames, conns, want)
	}
	if r.google.key != "secret" {
		t.Fatal("the server key must reach Google in the key header")
	}
	if !r.metric(`exec_api_dictation_takes_total{outcome="ok"} 1`) || !r.metric("exec_api_dictation_finalize_seconds_count 1") {
		t.Fatal("an ok take and its finalize latency must be counted")
	}
}

func TestSetupDisablesAutomaticTurnsAndAsksForTranscriptionOnly(t *testing.T) {
	r := newRig(t, nil, "hi")
	r.speak("t1")
	setup := r.google.setups[0]
	if setup["model"] != "models/"+Model {
		t.Fatalf("model = %v", setup["model"])
	}
	activity := setup["realtimeInputConfig"].(map[string]any)["automaticActivityDetection"].(map[string]any)
	if activity["disabled"] != true {
		t.Fatal("a pause mid-sentence must not end the take")
	}
	langs := setup["inputAudioTranscription"].(map[string]any)["languageCodes"].([]any)
	if len(langs) != 1 || langs[0] != "hi" {
		t.Fatalf("language hint = %v", langs)
	}
}

func TestNoLanguageHintMeansDetectTheLanguage(t *testing.T) {
	r := newRig(t, nil, "")
	r.speak("t1")
	if _, has := r.google.setups[0]["inputAudioTranscription"].(map[string]any)["languageCodes"]; has {
		t.Fatal("no hint must be sent when the person did not pick a language")
	}
}

func TestAudioSpokenBeforeGoogleIsReadyIsHeldAndSentInOrder(t *testing.T) {
	// The relay dials on connect and the setup is slow, so the take starts before Google is ready.
	r := newRig(t, nil, "", func(g *fakeGoogle) { g.setupDelay = 300 * time.Millisecond })
	got := r.speak("t1")
	if got.Type != frameFinal || got.Text == "" {
		t.Fatalf("final = %+v", got)
	}
	if _, frames := r.google.snapshot(); !reflect.DeepEqual(frames, []string{"start", "audio", "end"}) {
		t.Fatalf("held frames must arrive in order, got %v", frames)
	}
}

func TestOneGoogleConnectionServesManyTakes(t *testing.T) {
	r := newRig(t, nil, "")
	r.speak("t1")
	r.speak("t2")
	if conns, _ := r.google.snapshot(); conns != 1 {
		t.Fatalf("%d connections, want 1: a warm connection is the point", conns)
	}
}

func TestACancelledTakeDeliversNothingAndTheNextTakeIsClean(t *testing.T) {
	r := newRig(t, nil, "")
	r.send(map[string]any{"type": "take.start", "take": "t1"})
	r.audio(4800)
	// The first connection must have reached Google, or a cancel during the dial is counted as none.
	deadline := time.Now().Add(2 * time.Second)
	for conns, _ := r.google.snapshot(); conns < 1; conns, _ = r.google.snapshot() {
		if time.Now().After(deadline) {
			t.Fatal("the first take never reached Google")
		}
		time.Sleep(5 * time.Millisecond)
	}
	r.send(map[string]any{"type": "take.cancel"})
	got := r.speak("t2")
	if got.Take != "t2" || got.Type != frameFinal {
		t.Fatalf("the next frame must answer t2, got %+v", got)
	}
	if conns, _ := r.google.snapshot(); conns != 2 {
		t.Fatalf("a cancelled take leaves Google mid-turn: expected a fresh connection, got %d", conns)
	}
	if !r.metric(`exec_api_dictation_takes_total{outcome="cancelled"} 1`) {
		t.Fatal("a cancelled take must be counted")
	}
}

func TestSilenceIsAnEmptyFinalNotAnError(t *testing.T) {
	r := newRig(t, nil, "")
	r.google.answer = ""
	got := r.speak("t1")
	if got.Type != frameFinal || got.Text != "" {
		t.Fatalf("final = %+v", got)
	}
	if !r.metric(`exec_api_dictation_takes_total{outcome="empty"} 1`) {
		t.Fatal("a take with no words must be counted empty")
	}
}

func TestNoAnswerBecomesATimeoutError(t *testing.T) {
	r := newRig(t, func(c *Config) { c.FinalTimeout = 150 * time.Millisecond }, "")
	r.google.mute = true
	got := r.speak("t1")
	if got.Type != frameError || got.Code != codeTimeout || got.Take != "t1" {
		t.Fatalf("frame = %+v", got)
	}
	if !r.metric(`exec_api_dictation_takes_total{outcome="timeout"} 1`) {
		t.Fatal("a timeout must be counted")
	}
}

func TestGoogleHangingUpMidTakeIsReportedAndTheNextTakeRecovers(t *testing.T) {
	r := newRig(t, nil, "")
	r.google.killOnEnd = true
	if got := r.speak("t1"); got.Type != frameError || got.Code != codeUpstream {
		t.Fatalf("frame = %+v", got)
	}
	r.google.mu.Lock()
	r.google.killOnEnd = false
	r.google.mu.Unlock()
	if got := r.speak("t2"); got.Type != frameFinal {
		t.Fatalf("the next take must work on a fresh connection, got %+v", got)
	}
}

func TestATakeLongerThanTheLimitIsRefused(t *testing.T) {
	r := newRig(t, func(c *Config) { c.MaxTake = time.Second }, "")
	r.send(map[string]any{"type": "take.start", "take": "t1"})
	r.audio(bytesPerSecond / 2)
	r.audio(bytesPerSecond / 2)
	r.audio(2)
	if got := r.read(); got.Type != frameError || got.Code != codeTooLong {
		t.Fatalf("frame = %+v", got)
	}
}

func TestBadAudioIsRefusedWithoutHangingTheSocket(t *testing.T) {
	r := newRig(t, nil, "")
	r.send(map[string]any{"type": "take.start", "take": "t1"})
	r.send(map[string]any{"type": "take.audio", "data": "not base64 !!"})
	if got := r.read(); got.Type != frameError || got.Code != codeProtocol {
		t.Fatalf("frame = %+v", got)
	}
	if got := r.speak("t2"); got.Type != frameFinal {
		t.Fatalf("the socket must stay usable, got %+v", got)
	}
}

func TestAStartWithoutAnIDIsRefused(t *testing.T) {
	r := newRig(t, nil, "")
	r.send(map[string]any{"type": "take.start"})
	if got := r.read(); got.Type != frameError || got.Code != codeProtocol {
		t.Fatalf("frame = %+v", got)
	}
}

func TestLateAudioAndReleaseOfAFinishedTakeAreIgnored(t *testing.T) {
	r := newRig(t, nil, "")
	r.speak("t1")
	r.audio(4800)
	r.send(map[string]any{"type": "take.end"})
	if got := r.speak("t2"); got.Take != "t2" {
		t.Fatalf("stray frames must not answer anything, got %+v", got)
	}
}

func TestUsageIsRecordedOncePerTakeFromTheAudioTheRelaySaw(t *testing.T) {
	r := newRig(t, nil, "")
	r.speak("t1")
	deadline := time.Now().Add(2 * time.Second)
	for len(r.recorder.all()) == 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	events := r.recorder.all()
	if len(events) != 1 {
		t.Fatalf("%d usage events, want 1", len(events))
	}
	if events[0].AudioInputMS != 100 || events[0].Provider != "google" || events[0].ModelResolved != Model || events[0].RequestID == "" {
		t.Fatalf("event = %+v", events[0])
	}
}

func TestGoogleIsRetiredAfterEnoughTakes(t *testing.T) {
	r := newRig(t, func(c *Config) { c.MaxTakesPerUpstream = 2 }, "")
	r.speak("t1")
	r.speak("t2")
	r.speak("t3")
	if conns, _ := r.google.snapshot(); conns != 2 {
		t.Fatalf("%d connections, want 2: the session is replaced after 2 takes", conns)
	}
}

func TestAnIdleSocketIsClosed(t *testing.T) {
	r := newRig(t, func(c *Config) { c.IdleTimeout = 100 * time.Millisecond }, "")
	select {
	case <-r.done:
	case <-time.After(3 * time.Second):
		t.Fatal("an idle socket must end")
	}
}

func TestSlotsLimitSocketsPerPersonAndFreeWhenReleased(t *testing.T) {
	relay, err := New(Config{APIKey: "k", MaxPerUser: 1})
	if err != nil {
		t.Fatal(err)
	}
	release, err := relay.Acquire("u")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := relay.Acquire("u"); !errors.Is(err, ErrBusy) {
		t.Fatalf("second slot = %v, want ErrBusy", err)
	}
	if other, err := relay.Acquire("v"); err != nil {
		t.Fatalf("another person must not be limited: %v", err)
	} else {
		other()
	}
	release()
	if again, err := relay.Acquire("u"); err != nil {
		t.Fatalf("a released slot must be reusable: %v", err)
	} else {
		again()
	}
	if len(relay.slots) != 0 {
		t.Fatal("released slots must not linger")
	}
}

func TestNewRefusesAMissingKeyAndLanguageIsChecked(t *testing.T) {
	if _, err := New(Config{}); err == nil {
		t.Fatal("a relay with no key must not start")
	}
	for lang, ok := range map[string]bool{"": true, "hi": true, "pt-BR": true, "zh-Hant-TW": true, "english": false, "en_US": false, "x": false, "en-": false} {
		if ValidLanguage(lang) != ok {
			t.Errorf("ValidLanguage(%q) = %v, want %v", lang, !ok, ok)
		}
	}
}
