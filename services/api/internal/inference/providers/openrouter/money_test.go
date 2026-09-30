package openrouter

import (
	"math"
	"strings"
	"testing"
)

func TestMoneyIsTheExactDecimalOpenRouterSent(t *testing.T) {
	value := func(v float64) *float64 { return &v }
	cases := map[string]*float64{
		"0.000015036": value(0.000015036), // Jev: the value numeric(18,8) used to round
		"0.000019992": value(0.000019992),
		"0.0001":      value(0.0001),
		"12.5":        value(12.5),
		"0":           value(0),
		"":            nil,
		// float64 noise beyond the 12 decimals the ledger stores is not money
		"0.0000198":              value(0.000019800000000000003),
		"0.000000000001":         value(0.000000000001),
		"0.0000000000004 rounds": value(0.0000000000004), // below a trillionth of a dollar

	}
	for want, input := range cases {
		if strings.HasSuffix(want, " rounds") {
			want = "0"
		}
		if got := money(input); got != want {
			t.Errorf("money(%v) = %q, want %q", input, got, want)
		}
	}
	for _, bad := range []float64{-0.01, math.NaN(), math.Inf(1)} {
		if got := money(value(bad)); got != "" {
			t.Errorf("money(%v) = %q, want empty (not reported)", bad, got)
		}
	}
}

func TestCostSplitIsDroppedForBYOK(t *testing.T) {
	var got capture
	server := fakeOpenRouter(t, &got, "application/json", `{"id":"gen-b","object":"chat.completion","created":1,
		"model":"m","system_fingerprint":null,"choices":[{"index":0,"finish_reason":"stop","message":{"role":"assistant","content":"x"}}],
		"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2,"cost":0.000001,"is_byok":true,
		"cost_details":{"upstream_inference_cost":0.00002,"upstream_inference_prompt_cost":0.00001,"upstream_inference_completions_cost":0.00001}}}`)
	defer server.Close()
	response, err := testClient(t, server, noRetry).Chat(t.Context(), chatHello)
	if err != nil {
		t.Fatal(err)
	}
	if u := response.Usage; u.Cost != "0.000001" || u.Meters[0].Cost != "" || u.Meters[1].Cost != "" {
		t.Fatalf("BYOK usage = %+v; the upstream split is not our charge and must not be labelled as one", u)
	}
}
