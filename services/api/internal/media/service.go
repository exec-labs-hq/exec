// Package media serves image generation through the metered inference gateway.
package media

import (
	"context"
	"time"

	"github.com/exec/api/internal/inference"
)

type Gateway interface {
	GenerateImageOnce(context.Context, inference.Owner, string, inference.ImageRequest) (inference.ImageResponse, bool, error)
	ImageModels(context.Context) ([]inference.ImageModel, error)
}

type Service struct{ Gateway Gateway }

type Catalog struct {
	UpdatedAt string                 `json:"updated_at"`
	Default   string                 `json:"default"`
	Models    []inference.ImageModel `json:"models"`
}

func (s *Service) Models(ctx context.Context) (Catalog, error) {
	models, err := s.Gateway.ImageModels(ctx)
	if err != nil {
		return Catalog{}, err
	}
	return normalize(models, time.Now().UTC()), nil
}

func (s *Service) Generate(ctx context.Context, owner inference.Owner, key string, request inference.ImageRequest) (inference.ImageResponse, bool, error) {
	return s.Gateway.GenerateImageOnce(ctx, owner, key, request)
}
