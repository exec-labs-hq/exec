package voicelive

import (
	"encoding/json"
	"testing"
	"time"
)

const lessonAcceptedOutput = `{"ok":true,"steps":3,"note":"The lesson is playing."}`

func schedulingOf(t *testing.T, tools *geminiTools, id, output string) any {
	t.Helper()
	out := tools.answer(id, output)
	if len(out) != 1 {
		t.Fatalf("answer for %s released %d responses", id, len(out))
	}
	return out[0]["scheduling"]
}

func TestExplainIsSilentOnlyWhenTheLessonWasAccepted(t *testing.T) {
	cases := []struct {
		name, output string
		silent       bool
	}{
		{"accepted lesson", lessonAcceptedOutput, true},
		{"desktop failure", `{"ok":false,"error":"The lesson could not be drawn.","reasons":["bad step"]}`, false},
		{"invalid arguments", `{"ok":false,"error":"The arguments were not valid JSON."}`, false},
		{"timeout", `{"ok":false,"error":"That took too long."}`, false},
		{"runner failure", `{"ok":false,"error":"That did not work."}`, false},
		{"admission refusal", `{"ok":false,"error":"Too many calls at once."}`, false},
		{"zero steps", `{"ok":true,"steps":0}`, false},
		{"ok without steps", `{"ok":true}`, false},
		{"truncated", `{"ok":true,"truncated":true,"preview":"{\"ok\":true,\"steps\":3"}`, false},
		{"bare ok string", `ok`, false},
		{"string ok flag", `{"ok":"true","steps":3}`, false},
		{"not an object", `[true]`, false},
		{"malformed", `{"ok":true,"steps":`, false},
		{"empty", ``, false},
	}
	for _, c := range cases {
		tools := newGeminiTools(map[string]bool{"explain": true})
		tools.accept([]rawCall{{ID: "e1", Name: "explain"}}, marshal)
		want := "WHEN_IDLE"
		if c.silent {
			want = "SILENT"
		}
		if got := schedulingOf(t, tools, "e1", c.output); got != want {
			t.Errorf("%s: scheduling %v, want %s", c.name, got, want)
		}
	}
}

func TestOtherToolsStayAudibleEvenWithAnOkPayload(t *testing.T) {
	tools := newGeminiTools(map[string]bool{"open": true})
	tools.accept([]rawCall{{ID: "o1", Name: "open"}}, marshal)
	if got := schedulingOf(t, tools, "o1", lessonAcceptedOutput); got != "WHEN_IDLE" {
		t.Fatalf("scheduling %v", got)
	}
}

func TestServerRefusalOfAnExplainCallIsAudible(t *testing.T) {
	tools := newGeminiTools(map[string]bool{"explain": true})
	_, refused := tools.accept([]rawCall{{ID: "e1", Name: "other"}}, marshal)
	if len(refused) != 1 || refused[0]["scheduling"] != "WHEN_IDLE" {
		t.Fatalf("refused %v", refused)
	}
	big := make(map[string]any, 1)
	big["x"] = string(make([]byte, maxCallArgBytes+1))
	_, refused = tools.accept([]rawCall{{ID: "e2", Name: "explain", Args: big}}, marshal)
	if len(refused) != 1 || refused[0]["scheduling"] != "WHEN_IDLE" {
		t.Fatalf("oversized explain refusal %v", refused)
	}
}

func TestFailedLessonReservesItsSpokenAnswerAgainstQueuedNarration(t *testing.T) {
	old := awaitResultTimeout
	awaitResultTimeout = 5 * time.Second
	t.Cleanup(func() { awaitResultTimeout = old })
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, explainStartFrame)
	g.push(`{"toolCall":{"functionCalls":[{"id":"e1","name":"explain","args":{}}]}}`)
	for i := 0; i < 4; i++ {
		read(t, conn, ctx)
	}
	send(t, conn, ctx, `{"type":"session.commentary.append","event_id":"n1","content":"Line one."}`)
	read(t, conn, ctx)
	failure, _ := json.Marshal(`{"ok":false,"error":"The lesson could not be drawn."}`)
	send(t, conn, ctx, `{"type":"response.item.create","item":{"type":"function_call_output","call_id":"e1","output":`+string(failure)+`}}`)
	got := g.waitFor(2)
	if got[1]["toolResponse"].(map[string]any)["functionResponses"].([]any)[0].(map[string]any)["scheduling"] != "WHEN_IDLE" {
		t.Fatalf("failure must be announced: %v", got[1])
	}
	// The failure answer owns the next generation: the stale lesson line must wait for it.
	g.push(`{"serverContent":{"modelTurn":{"parts":[{"inlineData":{"mimeType":"audio/pcm;rate=24000","data":"` + pcm(1, 480) + `"}}]}}}`)
	read(t, conn, ctx)
	if g.count() != 2 {
		t.Fatal("queued commentary interrupted the failure announcement")
	}
	g.push(`{"serverContent":{"turnComplete":true}}`)
	g.waitFor(3)
}

func TestCancelledExplainProducesNoLateAnnouncement(t *testing.T) {
	tools := newGeminiTools(map[string]bool{"explain": true})
	tools.accept([]rawCall{{ID: "e1", Name: "explain"}}, marshal)
	cancelled, ready := tools.cancel([]string{"e1"})
	if len(cancelled) != 1 || len(ready) != 0 {
		t.Fatalf("cancel = %v %v", cancelled, ready)
	}
	if late := tools.answer("e1", `{"ok":false,"error":"That took too long."}`); len(late) != 0 {
		t.Fatalf("a cancelled call was answered late: %v", late)
	}
}
