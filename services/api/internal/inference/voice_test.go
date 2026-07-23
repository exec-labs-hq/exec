package inference

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"testing"
)

func TestParseCartesiaStream(t *testing.T) {
	audio := []byte{1, 2, 3, 4}
	stream := fmt.Sprintf("data: {\"type\":\"chunk\",\"data\":%q}\n\ndata: {\"type\":\"done\"}\n\n", base64.StdEncoding.EncodeToString(audio))
	var got []byte
	n, err := ParseCartesiaStream(bytes.NewBufferString(stream), func(b []byte) error { got = append(got, b...); return nil })
	if err != nil {
		t.Fatal(err)
	}
	if n != 4 || !bytes.Equal(got, audio) {
		t.Fatalf("n=%d got=%v", n, got)
	}
}

func TestParseDeepgramTranscript(t *testing.T) {
	tr, ok := ParseDeepgramTranscript([]byte(`{"type":"Results","is_final":true,"channel":{"alternatives":[{"transcript":"hello","confidence":0.9}]}}`))
	if !ok || tr.Text != "hello" || !tr.Final {
		t.Fatalf("transcript=%#v ok=%v", tr, ok)
	}
}
