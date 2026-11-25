package media

import (
	"slices"
	"strings"
	"time"

	"github.com/exec/api/internal/inference"
)

func normalize(models []inference.ImageModel, at time.Time) Catalog {
	models = slices.Clone(models)
	if models == nil {
		models = []inference.ImageModel{}
	}
	for i := range models {
		for rank, item := range featured {
			if models[i].Ref == item.id {
				models[i].Featured, models[i].Rank = true, rank+1
				models[i].Name, models[i].Maker, models[i].Blurb = item.name, item.maker, item.blurb
				break
			}
		}
	}
	slices.SortFunc(models, func(a, b inference.ImageModel) int {
		if a.Featured != b.Featured {
			if a.Featured {
				return -1
			}
			return 1
		}
		if a.Rank != b.Rank {
			return a.Rank - b.Rank
		}
		return strings.Compare(a.Ref, b.Ref)
	})
	result := Catalog{UpdatedAt: at.Format(time.RFC3339), Models: models}
	for _, model := range models {
		if model.Featured {
			result.Default = model.Ref
			break
		}
	}
	return result
}

func normalizeMedia(kind inference.MediaKind, models []inference.MediaModel, at time.Time) MediaCatalog {
	models = slices.Clone(models)
	if models == nil {
		models = []inference.MediaModel{}
	}
	curated := featuredByKind[kind]
	for i := range models {
		for rank, item := range curated {
			if models[i].Ref == item.id {
				models[i].Featured, models[i].Rank = true, rank+1
				models[i].Name, models[i].Maker, models[i].Blurb = item.name, item.maker, item.blurb
				break
			}
		}
	}
	slices.SortFunc(models, func(a, b inference.MediaModel) int {
		if a.Featured != b.Featured {
			if a.Featured {
				return -1
			}
			return 1
		}
		if a.Rank != b.Rank {
			return a.Rank - b.Rank
		}
		return strings.Compare(a.Ref, b.Ref)
	})
	result := MediaCatalog{UpdatedAt: at.Format(time.RFC3339), Kind: kind, Models: models}
	for _, model := range models {
		if model.Featured {
			result.Default = model.Ref
			break
		}
	}
	return result
}
