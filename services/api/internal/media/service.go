// Package media serves image, audio, and transcription requests through the metered inference gateway.
package media

import (
	"context"
	"time"

	"github.com/exec/api/internal/inference"
)

type Gateway interface {
	GenerateImageOnce(context.Context, inference.Owner, string, inference.ImageRequest) (inference.ImageResponse, bool, error)
	ImageModels(context.Context) ([]inference.ImageModel, error)
	MediaModels(context.Context, inference.MediaKind) ([]inference.MediaModel, error)
	StartAudioOnce(context.Context, inference.Owner, string, inference.AudioRequest) (*inference.AudioSession, error)
	TranscribeOnce(context.Context, inference.Owner, string, inference.TranscribeRequest) (inference.TranscribeResponse, bool, error)
}

type Service struct{ Gateway Gateway }

type Catalog struct {
	UpdatedAt string                 `json:"updated_at"`
	Default   string                 `json:"default"`
	Models    []inference.ImageModel `json:"models"`
}

type MediaCatalog struct {
	UpdatedAt string                 `json:"updated_at"`
	Default   string                 `json:"default"`
	Kind      inference.MediaKind    `json:"kind"`
	Models    []inference.MediaModel `json:"models"`
}

func (s *Service) Models(ctx context.Context) (Catalog, error) {
	if s == nil || s.Gateway == nil {
		return Catalog{}, &inference.Error{Kind: inference.KindInternal}
	}
	models, err := s.Gateway.ImageModels(ctx)
	if err != nil {
		return Catalog{}, err
	}
	return normalize(models, time.Now().UTC()), nil
}

func (s *Service) MediaModels(ctx context.Context, kind inference.MediaKind) (MediaCatalog, error) {
	if s == nil || s.Gateway == nil {
		return MediaCatalog{}, &inference.Error{Kind: inference.KindInternal}
	}
	models, err := s.Gateway.MediaModels(ctx, kind)
	if err != nil {
		return MediaCatalog{}, err
	}
	return normalizeMedia(kind, models, time.Now().UTC()), nil
}

func (s *Service) Generate(ctx context.Context, owner inference.Owner, key string, request inference.ImageRequest) (inference.ImageResponse, bool, error) {
	if s == nil || s.Gateway == nil {
		return inference.ImageResponse{}, false, &inference.Error{Kind: inference.KindInternal}
	}
	return s.Gateway.GenerateImageOnce(ctx, owner, key, request)
}

func (s *Service) StartAudio(ctx context.Context, owner inference.Owner, key string, request inference.AudioRequest) (*inference.AudioSession, error) {
	if s == nil || s.Gateway == nil {
		return nil, &inference.Error{Kind: inference.KindInternal}
	}
	return s.Gateway.StartAudioOnce(ctx, owner, key, request)
}

func (s *Service) Transcribe(ctx context.Context, owner inference.Owner, key string, request inference.TranscribeRequest) (inference.TranscribeResponse, bool, error) {
	if s == nil || s.Gateway == nil {
		return inference.TranscribeResponse{}, false, &inference.Error{Kind: inference.KindInternal}
	}
	return s.Gateway.TranscribeOnce(ctx, owner, key, request)
}
