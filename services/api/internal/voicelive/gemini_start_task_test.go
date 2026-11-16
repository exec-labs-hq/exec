package voicelive

import (
	"encoding/json"
	"testing"
	"time"
)

const startTaskStartFrame = `{"type":"session.start","session":{"delegation":{"type":"responses","responses":{"tools":[` +
	`{"type":"function","name":"open_tab","description":"d","parameters":{"type":"object"}},` +
	`{"type":"function","name":"start_task","description":"d","parameters":{"type":"object"}}]}}}}`

const startTaskAcceptedOutput = `{"ok":true,"status":"started","note":"The work is running. No spoken update is needed now; its result will be spoken when ready."}`

func TestStartTaskSpeechSchedulingUsesFreshAdmission(t *testing.T) {
	cases := []struct {
		name   string
		tool   string
		output string
		silent bool
	}{
		{"accepted started", "start_task", startTaskAcceptedOutput, true},
		{"new task acknowledgement", "start_task", `{"ok":true,"status":"started","acknowledge":true}`, false},
		{"duplicate stays quiet", "start_task", `{"ok":true,"status":"started","acknowledge":false}`, true},
		{"acknowledge without acceptance", "start_task", `{"ok":false,"status":"started","acknowledge":true}`, false},
		{"busy refusal", "start_task", `{"ok":false,"error":"Too many tasks are already running."}`, false},
		{"empty refusal", "start_task", `{"ok":false,"error":"There was no request to hand over."}`, false},
		{"missing status", "start_task", `{"ok":true}`, false},
		{"wrong status", "start_task", `{"ok":true,"status":"queued"}`, false},
		{"malformed json", "start_task", `not-json`, false},
		{"ok false with started", "start_task", `{"ok":false,"status":"started"}`, false},
		{"other tool with started output", "open_tab", startTaskAcceptedOutput, false},
	}
	for _, tc := range cases {
		tools := newGeminiTools(map[string]bool{tc.tool: true})
		tools.accept([]rawCall{{ID: "t1", Name: tc.tool}}, marshal)
		out := tools.answer("t1", tc.output)
		if len(out) != 1 {
			t.Fatalf("%s: expected 1 answer, got %d", tc.name, len(out))
		}
		want := "WHEN_IDLE"
		if tc.silent {
			want = "SILENT"
		}
		if got := out[0]["scheduling"]; got != want {
			t.Errorf("%s: scheduling = %v, want %s", tc.name, got, want)
		}
	}
}

func TestAcknowledgedStartTaskKeepsNarrationBehindItsSpokenAnswer(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, startTaskStartFrame)
	g.push(`{"toolCall":{"functionCalls":[{"id":"s1","name":"start_task","args":{"request":"Check the code"}}]}}`)
	for range 4 {
		read(t, conn, ctx)
	}
	send(t, conn, ctx, `{"type":"session.commentary.append","event_id":"n1","content":"The check passed."}`)
	read(t, conn, ctx)
	output, _ := json.Marshal(`{"ok":true,"status":"started","acknowledge":true,"note":"Briefly say you are working on it."}`)
	send(t, conn, ctx, `{"type":"response.item.create","item":{"type":"function_call_output","call_id":"s1","output":`+string(output)+`}}`)
	got := g.waitFor(2)
	answer := got[1]["toolResponse"].(map[string]any)["functionResponses"].([]any)[0].(map[string]any)
	if answer["scheduling"] != "WHEN_IDLE" {
		t.Fatalf("new background work must allow its acknowledgement before completion: %v", answer)
	}
	g.push(`{"serverContent":{"modelTurn":{"parts":[{"inlineData":{"mimeType":"audio/pcm;rate=24000","data":"` + pcm(1, 480) + `"}}]}}}`)
	read(t, conn, ctx)
	if g.count() != 2 {
		t.Fatal("the worker result interrupted its initial acknowledgement")
	}
	g.push(`{"serverContent":{"turnComplete":true}}`)
	got = g.waitFor(3)
	if got[2]["clientContent"] == nil {
		t.Fatalf("the worker result was not released after the acknowledgement: %v", got[2])
	}
}

func TestStartTaskAcceptedAnswerIsSilentAndDoesNotBlockNarration(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, startTaskStartFrame)
	g.push(`{"toolCall":{"functionCalls":[{"id":"s1","name":"start_task","args":{"request":"Teach me how"}}]}}`)
	for range 4 {
		read(t, conn, ctx)
	}
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	send(t, conn, ctx, `{"type":"session.commentary.append","event_id":"n1","content":"Scene one."}`)
	read(t, conn, ctx)
	send(t, conn, ctx, `{"type":"response.item.create","item":{"type":"function_call_output","call_id":"s1","output":"{\"ok\":true,\"status\":\"started\"}"}}`)
	send(t, conn, ctx, `{"type":"response.create"}`)
	got := g.waitFor(3)
	resp := got[1]["toolResponse"].(map[string]any)["functionResponses"].([]any)[0].(map[string]any)
	if resp["scheduling"] != "SILENT" || got[2]["clientContent"] == nil {
		t.Fatalf("accepted start_task must be SILENT and let commentary speak immediately: %v", got[1:])
	}
}

func TestServerRefusalOfAStartTaskCallIsAudible(t *testing.T) {
	tools := newGeminiTools(map[string]bool{"start_task": true})
	_, refused := tools.accept([]rawCall{{ID: "s1", Name: "other"}}, marshal)
	if len(refused) != 1 || refused[0]["scheduling"] != "WHEN_IDLE" {
		t.Fatalf("refused %v", refused)
	}
	big := make(map[string]any, 1)
	big["x"] = string(make([]byte, maxCallArgBytes+1))
	_, refused = tools.accept([]rawCall{{ID: "s2", Name: "start_task", Args: big}}, marshal)
	if len(refused) != 1 || refused[0]["scheduling"] != "WHEN_IDLE" {
		t.Fatalf("oversized start_task refusal %v", refused)
	}
}

func TestFailedStartTaskReservesItsSpokenAnswerAgainstQueuedNarration(t *testing.T) {
	old := awaitResultTimeout
	awaitResultTimeout = 5 * time.Second
	t.Cleanup(func() { awaitResultTimeout = old })
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, startTaskStartFrame)
	g.push(`{"toolCall":{"functionCalls":[{"id":"s1","name":"start_task","args":{}}]}}`)
	for range 4 {
		read(t, conn, ctx)
	}
	send(t, conn, ctx, `{"type":"session.commentary.append","event_id":"n1","content":"Line one."}`)
	read(t, conn, ctx)
	failure, _ := json.Marshal(`{"ok":false,"error":"Too many tasks are already running."}`)
	send(t, conn, ctx, `{"type":"response.item.create","item":{"type":"function_call_output","call_id":"s1","output":`+string(failure)+`}}`)
	got := g.waitFor(2)
	if got[1]["toolResponse"].(map[string]any)["functionResponses"].([]any)[0].(map[string]any)["scheduling"] != "WHEN_IDLE" {
		t.Fatalf("failure must be announced: %v", got[1])
	}
	g.push(`{"serverContent":{"modelTurn":{"parts":[{"inlineData":{"mimeType":"audio/pcm;rate=24000","data":"` + pcm(1, 480) + `"}}]}}}`)
	read(t, conn, ctx)
	if g.count() != 2 {
		t.Fatal("queued commentary interrupted the failure announcement")
	}
	g.push(`{"serverContent":{"turnComplete":true}}`)
	g.waitFor(3)
}

func TestCancelledStartTaskProducesNoLateAnnouncement(t *testing.T) {
	tools := newGeminiTools(map[string]bool{"start_task": true})
	tools.accept([]rawCall{{ID: "s1", Name: "start_task"}}, marshal)
	cancelled, ready := tools.cancel([]string{"s1"})
	if len(cancelled) != 1 || len(ready) != 0 {
		t.Fatalf("cancel = %v %v", cancelled, ready)
	}
	for _, output := range []string{`{"ok":false,"error":"That took too long."}`, `{"ok":true,"status":"started","acknowledge":true}`} {
		if late := tools.answer("s1", output); len(late) != 0 {
			t.Fatalf("a cancelled call was answered late: %v", late)
		}
	}
}
