package voicelive

import (
	"encoding/json"
	"slices"
	"strconv"
)

const (
	maxOpenCalls    = 64
	maxSeenCalls    = 256
	maxCallArgBytes = 64 << 10
)

type geminiBatch struct {
	outstanding int
	responses   []map[string]any
}

// heldAnswer is a tool answer waiting for its siblings; it keeps the call correlated until sent.
type heldAnswer struct {
	batch *geminiBatch
	name  string
}

// output is the answer already produced for id, still held for its siblings.
func (h heldAnswer) output(id string) any {
	for _, r := range h.batch.responses {
		if r["id"] == id {
			return r["response"].(map[string]any)["output"]
		}
	}
	return nil
}

type geminiCall struct {
	name  string
	batch *geminiBatch
}

// geminiTools tracks the calls Gemini has made and not yet had answered. Not safe for concurrent
// use: the session mutex guards it.
type geminiTools struct {
	names     map[string]bool
	calls     map[string]*geminiCall
	buffered  map[string]heldAnswer // answered, held back for siblings; bounded by open calls
	seen      map[string]struct{}
	seenOrder []string
	seq       int
	invalid   bool // a call arrived with a missing or oversized id
}

func newGeminiTools(names map[string]bool) *geminiTools {
	return &geminiTools{names: names, calls: map[string]*geminiCall{}, buffered: map[string]heldAnswer{}, seen: map[string]struct{}{}}
}

type rawCall struct {
	ID   string         `json:"id"`
	Name string         `json:"name"`
	Args map[string]any `json:"args"`
}

func (t *geminiTools) remember(id string) bool {
	if _, dup := t.seen[id]; dup {
		return false
	}
	if len(t.seenOrder) >= maxSeenCalls {
		delete(t.seen, t.seenOrder[0])
		t.seenOrder = t.seenOrder[1:]
	}
	t.seen[id] = struct{}{}
	t.seenOrder = append(t.seenOrder, id)
	return true
}

func response(id, name string, output any) map[string]any {
	scheduling := "WHEN_IDLE"
	if (name == "start_task" && taskAccepted(output)) || (name == "explain" && lessonAccepted(output)) {
		// Accepted background work and lessons speak later as commentary/narration, so their own answer stays quiet.
		scheduling = "SILENT"
	}
	return map[string]any{"id": id, "name": name, "scheduling": scheduling, "response": map[string]any{"output": output}}
}

func taskAccepted(output any) bool {
	text, ok := output.(string)
	if !ok {
		return false
	}
	var answer struct {
		OK     *bool  `json:"ok"`
		Status string `json:"status"`
	}
	if json.Unmarshal([]byte(text), &answer) != nil || answer.OK == nil || !*answer.OK {
		return false
	}
	return answer.Status == "started"
}

// lessonAccepted reports whether output is the desktop's explain success answer: JSON text of an
// object with ok:true and at least one step. Failures, refusals, truncation and anything
// unrecognized are not accepted, so they are spoken instead of leaving the person in silence.
func lessonAccepted(output any) bool {
	text, ok := output.(string)
	if !ok {
		return false
	}
	var answer struct {
		OK    *bool    `json:"ok"`
		Steps *float64 `json:"steps"`
	}
	if json.Unmarshal([]byte(text), &answer) != nil || answer.OK == nil || !*answer.OK {
		return false
	}
	return answer.Steps != nil && *answer.Steps >= 1
}

// accept turns one toolCall message into a batch. It returns the client events to emit (each call
// added, its arguments, done, then one delegate end) and immediate failure answers for calls that
// must not run (unknown tool, oversized arguments, too many open calls). Repeated ids are ignored.
func (t *geminiTools) accept(calls []rawCall, marshal func(any) []byte) (events [][]byte, refused []map[string]any) {
	for _, call := range calls {
		if call.ID == "" || len(call.ID) > maxCallIDBytes {
			t.invalid = true // no way to answer it: the session must end visibly
			return nil, nil
		}
	}
	t.seq++
	delegation := "gemini_tc_" + strconv.Itoa(t.seq)
	batch := &geminiBatch{}
	event := func(v map[string]any) {
		events = append(events, marshal(map[string]any{"type": "response.event", "delegation_id": delegation, "event": v}))
	}
	for _, call := range calls {
		id := call.ID
		_, open := t.calls[id]
		if _, held := t.buffered[id]; open || held || !t.remember(id) {
			continue
		}
		args := marshal(call.Args)
		if call.Args == nil {
			args = []byte("{}")
		}
		if !t.names[call.Name] || len(args) > maxCallArgBytes || len(t.calls)+len(t.buffered) >= maxOpenCalls {
			refused = append(refused, response(id, call.Name, map[string]any{"error": "The tool call was not run."}))
			continue
		}
		t.calls[id] = &geminiCall{name: call.Name, batch: batch}
		batch.outstanding++
		item := func(extra map[string]any) map[string]any {
			m := map[string]any{"type": "function_call", "id": id, "call_id": id, "name": call.Name}
			for k, v := range extra {
				m[k] = v
			}
			return m
		}
		event(map[string]any{"type": "response.output_item.added", "item": item(nil)})
		event(map[string]any{"type": "response.function_call_arguments.delta", "item_id": id, "delta": string(args)})
		event(map[string]any{"type": "response.output_item.done", "item": item(map[string]any{"arguments": string(args)})})
	}
	if batch.outstanding > 0 {
		event(map[string]any{"type": "response.completed"})
	}
	return events, refused
}

// answer records a tool result. When it completes its batch it returns the answers to send.
func (t *geminiTools) answer(id, output string) []map[string]any {
	call, ok := t.calls[id]
	if !ok {
		return nil
	}
	delete(t.calls, id)
	call.batch.responses = append(call.batch.responses, response(id, call.name, output))
	call.batch.outstanding--
	t.buffered[id] = heldAnswer{call.batch, call.name}
	return t.take(call.batch, false)
}

// take hands over a batch's held answers (all of them done, or forced) and forgets their ids.
func (t *geminiTools) take(b *geminiBatch, force bool) []map[string]any {
	if len(b.responses) == 0 || (b.outstanding > 0 && !force) {
		return nil
	}
	out := b.responses
	b.responses = nil
	for _, r := range out {
		delete(t.buffered, r["id"].(string))
	}
	return out
}

// flush returns the answers held back for calls still waiting on others: the voice said "continue".
func (t *geminiTools) flush() []map[string]any {
	var out []map[string]any
	done := map[*geminiBatch]bool{}
	for _, h := range t.buffered {
		if !done[h.batch] {
			done[h.batch] = true
			out = append(out, t.take(h.batch, true)...)
		}
	}
	return out
}

// cancel forgets the named calls, open or answered-but-held, so a cancelled call's answer is never
// sent upstream. It returns the ids that were known, plus any answers the cancellation completed.
func (t *geminiTools) cancel(ids []string) (cancelled []string, ready []map[string]any) {
	for _, id := range ids {
		if call, ok := t.calls[id]; ok {
			delete(t.calls, id)
			cancelled = append(cancelled, id)
			call.batch.outstanding--
			ready = append(ready, t.take(call.batch, false)...)
		} else if h, ok := t.buffered[id]; ok {
			delete(t.buffered, id)
			cancelled = append(cancelled, id)
			h.batch.responses = slices.DeleteFunc(h.batch.responses, func(r map[string]any) bool { return r["id"] == id })
		}
	}
	return cancelled, ready
}

func (t *geminiTools) cancelAll() []retiredCall {
	ids := make([]retiredCall, 0, len(t.calls))
	for id, call := range t.calls {
		ids = append(ids, retiredCall{id: id, name: call.name})
	}
	for id, h := range t.buffered {
		ids = append(ids, retiredCall{id: id, name: h.name, result: h.output(id)})
	}
	clear(t.calls)
	clear(t.buffered)
	return ids
}
