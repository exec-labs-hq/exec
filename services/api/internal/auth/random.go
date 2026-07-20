package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
)

func RandomSecret() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}
func HashSecret(v string) []byte { h := sha256.Sum256([]byte(v)); return h[:] }
