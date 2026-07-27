// Package users owns Exec product-user lifecycle operations.
package users

import (
	"time"

	"github.com/google/uuid"
)

const (
	StatusActive   = "active"
	StatusDisabled = "disabled"
	StatusDeleted  = "deleted"
)

type User struct {
	ID            uuid.UUID  `json:"id"`
	Email         string     `json:"email"`
	EmailVerified bool       `json:"email_verified"`
	DisplayName   string     `json:"display_name"`
	GivenName     string     `json:"given_name"`
	FamilyName    string     `json:"family_name"`
	AvatarURL     string     `json:"avatar_url"`
	Locale        string     `json:"locale"`
	Status        string     `json:"-"`
	LastLoginAt   *time.Time `json:"-"`
	CreatedAt     time.Time  `json:"-"`
	UpdatedAt     time.Time  `json:"-"`
	DeletedAt     *time.Time `json:"-"`
}

type CreateParams struct {
	ID            uuid.UUID
	Email         string
	EmailVerified bool
	DisplayName   string
	GivenName     string
	FamilyName    string
	AvatarURL     string
	Locale        string
}

type ProviderProfile struct {
	Email         string
	EmailVerified bool
	GivenName     string
	FamilyName    string
	AvatarURL     string
}

type OwnedProfilePatch struct {
	DisplayName *string
	Locale      *string
}
