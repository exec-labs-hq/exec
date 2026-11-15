package voicelive

import (
	"testing"
)

const startTaskStartFrame = `{"type":"session.start","session":{"delegation":{"type":"responses","responses":{"tools":[` +
	`{"type":"function","name":"open_tab","description":"d","parameters":{"type":"object"}},` +
	`{"type":"function","name":"start_task","description":"d","parameters":{"type":"object"}}]}}}}`

const startTaskAcceptedOutput = `{"ok":true,"status":"started","note":"The work is running. No spoken update is needed now; its result will be spoken when ready."}`

func TestStartTaskIsSilentOnlyWhenAcceptedAsStarted(t *testing.T) {
	cases := []struct {
		name   string
		tool   string
		output string
		silent bool
	}{
		{"accepted started", "start_task", startTaskAcceptedOutput, true},
		{"busy refusal", "start_task", `{"ok":false,"error":"Too many tasks are already running."}`, false},
		{"empty refusal", "start_task", `{"ok":false,"error":"There was no request to hand over."}`, false},
		{"missing status", "start_task", `{"ok":true}`, false},
		{"wrong status", "start_task", `{"ok":true,"status":"queued"}`, false},
		{"malformed json", "start_task", `not-json`, false},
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
