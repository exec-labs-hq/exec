// Package auth owns external identities and Exec session credentials.
package auth

import (
	"time"

	"github.com/google/uuid"
)

type Identity struct {
	ID              uuid.UUID
	UserID          uuid.UUID
	Provider        string
	Issuer          string
	ProviderSubject string
	ProviderEmail   string
	CreatedAt       time.Time
	UpdatedAt       time.Time
}

type Session struct {
	ID                        uuid.UUID
	UserID                    uuid.UUID
	RefreshTokenHash          []byte
	PreviousRefreshTokenHash  []byte
	PreviousRefreshValidUntil *time.Time
	RotationCounter           int64
	DeviceID                  string
	DeviceName                string
	RefreshExpiresAt          time.Time
	AbsoluteExpiresAt         time.Time
	LastUsedAt                time.Time
	RevokedAt                 *time.Time
	CreatedAt                 time.Time
	UpdatedAt                 time.Time
}

type LoginCode struct {
	ID         uuid.UUID
	UserID     uuid.UUID
	CodeHash   []byte
	ExpiresAt  time.Time
	ConsumedAt *time.Time
	CreatedAt  time.Time
}
