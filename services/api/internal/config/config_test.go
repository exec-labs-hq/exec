package config

import "testing"

func TestValidAppCallback(t *testing.T) {
	t.Parallel()
	for _, test := range []struct {
		name, callback, environment string
		want                        bool
	}{
		{"production custom scheme", "vox://auth/complete", "production", true},
		{"development custom scheme", "vox://auth/complete", "development", true},
		{"development fixed loopback", "http://127.0.0.1:47821/auth/complete", "development", true},
		{"production rejects loopback", "http://127.0.0.1:47821/auth/complete", "production", false},
		{"development rejects localhost alias", "http://localhost:47821/auth/complete", "development", false},
		{"development rejects arbitrary port", "http://127.0.0.1:9999/auth/complete", "development", false},
		{"custom callback rejects query", "vox://auth/complete?next=bad", "development", false},
	} {
		test := test
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			if got := validAppCallback(test.callback, test.environment); got != test.want {
				t.Fatalf("validAppCallback(%q, %q) = %v, want %v", test.callback, test.environment, got, test.want)
			}
		})
	}
}
