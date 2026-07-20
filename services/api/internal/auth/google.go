package auth

import (
	"context"
	"errors"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"
)

const GoogleIssuer = "https://accounts.google.com"

type GoogleClaims struct {
	Issuer, Subject, Email, Name, GivenName, FamilyName, Picture, Locale, Nonce string
	EmailVerified                                                               bool
}

type GoogleClient interface {
	AuthURL(state, challenge, nonce string) string
	Exchange(context.Context, string, string, string) (GoogleClaims, error)
}

type googleClient struct {
	oauth    oauth2.Config
	verifier *oidc.IDTokenVerifier
}

func NewGoogleClient(ctx context.Context, clientID, secret, redirect string) (GoogleClient, error) {
	provider, err := oidc.NewProvider(ctx, GoogleIssuer)
	if err != nil {
		return nil, err
	}
	return &googleClient{oauth: oauth2.Config{ClientID: clientID, ClientSecret: secret, RedirectURL: redirect, Endpoint: provider.Endpoint(), Scopes: []string{oidc.ScopeOpenID, "email", "profile"}}, verifier: provider.Verifier(&oidc.Config{ClientID: clientID})}, nil
}
func (g *googleClient) AuthURL(state, challenge, nonce string) string {
	return g.oauth.AuthCodeURL(state, oauth2.SetAuthURLParam("code_challenge", challenge), oauth2.SetAuthURLParam("code_challenge_method", "S256"), oauth2.SetAuthURLParam("nonce", nonce), oauth2.SetAuthURLParam("prompt", "select_account"))
}
func (g *googleClient) Exchange(ctx context.Context, code, verifier, nonce string) (GoogleClaims, error) {
	tok, err := g.oauth.Exchange(ctx, code, oauth2.SetAuthURLParam("code_verifier", verifier))
	if err != nil {
		return GoogleClaims{}, err
	}
	raw, ok := tok.Extra("id_token").(string)
	if !ok {
		return GoogleClaims{}, errors.New("missing id token")
	}
	id, err := g.verifier.Verify(ctx, raw)
	if err != nil {
		return GoogleClaims{}, err
	}
	var c struct {
		Issuer        string `json:"iss"`
		Subject       string `json:"sub"`
		Email         string `json:"email"`
		EmailVerified bool   `json:"email_verified"`
		Name          string `json:"name"`
		Given         string `json:"given_name"`
		Family        string `json:"family_name"`
		Picture       string `json:"picture"`
		Locale        string `json:"locale"`
		Nonce         string `json:"nonce"`
	}
	if err = id.Claims(&c); err != nil {
		return GoogleClaims{}, err
	}
	if c.Issuer != GoogleIssuer || c.Subject == "" || !c.EmailVerified || c.Email == "" || c.Nonce != nonce {
		return GoogleClaims{}, errors.New("invalid identity claims")
	}
	return GoogleClaims{Issuer: c.Issuer, Subject: c.Subject, Email: c.Email, EmailVerified: c.EmailVerified, Name: c.Name, GivenName: c.Given, FamilyName: c.Family, Picture: c.Picture, Locale: c.Locale, Nonce: c.Nonce}, nil
}
