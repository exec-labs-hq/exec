package db

import (
	"context"
	"testing"
)

func TestOpenWithoutDatabaseURL(t *testing.T) {
	handles, err := Open(context.Background(), "")
	if err != nil {
		t.Fatalf("Open empty URL returned error: %v", err)
	}
	if handles == nil {
		t.Fatal("handles is nil")
	}
	if handles.Pool != nil {
		t.Fatal("Pool should be nil without DATABASE_URL")
	}
	if handles.ORM != nil {
		t.Fatal("ORM should be nil without DATABASE_URL")
	}
	handles.Close()
}
