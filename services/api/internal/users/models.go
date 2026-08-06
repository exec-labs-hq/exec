package users

import "time"

type User struct {
	ID            string     `json:"id"`
	Email         string     `json:"email"`
	EmailVerified bool       `json:"email_verified"`
	DisplayName   string     `json:"display_name"`
	GivenName     string     `json:"given_name"`
	FamilyName    string     `json:"family_name"`
	AvatarURL     string     `json:"avatar_url"`
	CreatedAt     time.Time  `json:"-"`
	UpdatedAt     time.Time  `json:"-"`
	DeletedAt     *time.Time `json:"-"`
}
