package inference

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestDeepgramPricingFixtures(t *testing.T) {
	p := DeepgramPricing{BaseRatePerMinute: "0.0048", DiarizationRate: "0.0020", RedactionRate: "0.0020", KeytermRate: "0.0013", Profile: "nova-3", Version: "test", EffectiveAt: time.Now()}
	cases := []struct {
		name     string
		seconds  int64
		channels int
		features DeepgramFeatures
		want     string
	}{
		{"15s", 15, 1, DeepgramFeatures{}, "0.00120000"}, {"5m30s", 330, 1, DeepgramFeatures{}, "0.02640000"}, {"hour", 3600, 1, DeepgramFeatures{}, "0.28800000"}, {"stereo", 600, 2, DeepgramFeatures{}, "0.09600000"}, {"diarization", 95, 1, DeepgramFeatures{Diarization: true}, "0.01076667"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			bytes := tc.seconds * 16000 * 2 * int64(tc.channels)
			cost, _, _, _, err := CalculateDeepgramCost(bytes, 16000, tc.channels, p, tc.features)
			if err != nil {
				t.Fatal(err)
			}
			if cost.TotalUSD != tc.want {
				t.Fatalf("cost=%s want=%s", cost.TotalUSD, tc.want)
			}
		})
	}
}

func TestPricingCatalogMapsExactModelsWithoutCrossApplying(t *testing.T) {
	catalog, err := LoadPricingCatalog(filepath.Join("..", "..", "pricing.json"))
	if err != nil {
		t.Fatal(err)
	}
	sonic2, err := CalculateCartesiaCost(900, catalog.CartesiaFor("sonic-2"))
	if err != nil {
		t.Fatal(err)
	}
	if sonic2.TotalUSD != "0.00450000" || sonic2.Accuracy != "contract_calculated" {
		t.Fatalf("sonic2=%#v", sonic2)
	}
	sonic35, err := CalculateCartesiaCost(900, catalog.CartesiaFor("sonic-3.5"))
	if err != nil {
		t.Fatal(err)
	}
	if sonic35.Status != "unavailable" || sonic35.TotalUSD != "0.00000000" || sonic35.Profile != "cartesia/sonic-3.5-credit-plan" {
		t.Fatalf("sonic35=%#v", sonic35)
	}
	unknown, err := CalculateCartesiaCost(900, catalog.CartesiaFor("future-model"))
	if err != nil {
		t.Fatal(err)
	}
	if unknown.Status != "unavailable" || unknown.Profile != "cartesia/future-model" {
		t.Fatalf("unknown=%#v", unknown)
	}
	unpriced, _, _, _, err := CalculateDeepgramCost(16000*2*60, 16000, 1, catalog.DeepgramFor("future-model"), DeepgramFeatures{})
	if err != nil {
		t.Fatal(err)
	}
	if unpriced.Status != "unavailable" {
		t.Fatalf("unpriced=%#v", unpriced)
	}
}

func TestCartesiaCreditProfileIsEstimatedWhenFullyConfigured(t *testing.T) {
	pricing := CartesiaPricing{Mode: "credits", CreditsPerMillionCharacters: "200", EffectiveUSDPerCredit: "0.01", Profile: "sonic-3.5", Version: "test", EffectiveAt: time.Now()}
	cost, err := CalculateCartesiaCost(10_000, pricing)
	if err != nil {
		t.Fatal(err)
	}
	if cost.ProviderCredits != "2.00000000" || cost.TotalUSD != "0.02000000" || cost.Accuracy != "estimated" || cost.Status != "final" {
		t.Fatalf("cost=%#v", cost)
	}
}

func TestPricingCatalogRejectsInvalidOrCrossModeConfiguration(t *testing.T) {
	path := filepath.Join(t.TempDir(), "pricing.json")
	if err := os.WriteFile(path, []byte(`{"version":"v1","effective_at":"2026-01-01T00:00:00Z","deepgram":{},"cartesia":{"sonic-3.5":{"profile":"bad","mode":"character"}}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadPricingCatalog(path); err == nil {
		t.Fatal("expected missing character rate to fail")
	}
}
