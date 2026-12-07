package adsbdb

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/muskeg/squawk/internal/store"
)

func TestLookupUsesPersistentPositiveAndNegativeCache(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	var mu sync.Mutex
	requests := make(map[string]int)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		requests[r.URL.Path]++
		mu.Unlock()
		if r.URL.Path != "/v0/aircraft/a835af" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprint(w, `{"response":{"aircraft":{"type":"G650 ER","mode_s":"A835AF","registration":"N628TS","url_photo_thumbnail":"https://example.test/photo.jpg"}}}`)
	}))
	defer upstream.Close()

	service, err := New(st, Config{BaseURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	first, err := service.Lookup(context.Background(), "a835af")
	if err != nil {
		t.Fatal(err)
	}
	second, err := service.Lookup(context.Background(), "A835AF")
	if err != nil {
		t.Fatal(err)
	}
	if !first.Found || first.Aircraft.Registration != "N628TS" ||
		!second.Found || second.CacheStatus != "hit" {
		t.Fatalf("positive results = %#v, %#v", first, second)
	}

	missing, err := service.Lookup(context.Background(), "ABC123")
	if err != nil {
		t.Fatal(err)
	}
	missingAgain, err := service.Lookup(context.Background(), "ABC123")
	if err != nil {
		t.Fatal(err)
	}
	if missing.Found || missingAgain.Found || missingAgain.CacheStatus != "hit" {
		t.Fatalf("negative results = %#v, %#v", missing, missingAgain)
	}

	reopened, err := New(st, Config{BaseURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	reloaded, err := reopened.Lookup(context.Background(), "A835AF")
	if err != nil {
		t.Fatal(err)
	}
	if reloaded.CacheStatus != "hit" {
		t.Fatalf("cache status after new service = %q", reloaded.CacheStatus)
	}
	mu.Lock()
	defer mu.Unlock()
	if requests["/v0/aircraft/a835af"] != 1 || requests["/v0/aircraft/abc123"] != 1 {
		t.Fatalf("upstream requests = %#v", requests)
	}
}

func TestLookupReturnsStaleCacheWhenUpstreamFails(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	now := time.Date(2026, time.December, 6, 12, 0, 0, 0, time.UTC)
	failing := false
	requests := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		if failing {
			http.Error(w, "temporarily unavailable", http.StatusServiceUnavailable)
			return
		}
		_, _ = fmt.Fprint(w, `{"response":{"aircraft":{"mode_s":"A835AF","registration":"N628TS"}}}`)
	}))
	defer upstream.Close()

	service, err := New(st, Config{
		BaseURL: upstream.URL, PositiveTTL: time.Hour, NegativeTTL: time.Hour,
		Now: func() time.Time { return now },
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.Lookup(context.Background(), "A835AF"); err != nil {
		t.Fatal(err)
	}
	now = now.Add(2 * time.Hour)
	failing = true

	result, err := service.Lookup(context.Background(), "A835AF")
	if err != nil {
		t.Fatal(err)
	}
	if !result.Stale || result.CacheStatus != "stale" || !result.Found {
		t.Fatalf("stale result = %#v", result)
	}
	if requests != 2 {
		t.Fatalf("requests = %d, want 2", requests)
	}
}

func TestLookupRouteCachesDepartureAndArrival(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	requests := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		_, _ = fmt.Fprint(w, `{"response":{"flightroute":{"callsign":"UAE1","airline":{"name":"Emirates","icao":"UAE"},"origin":{"iata_code":"DXB","icao_code":"OMDB","municipality":"Dubai","name":"Dubai International Airport"},"destination":{"iata_code":"LHR","icao_code":"EGLL","municipality":"London","name":"London Heathrow Airport"}}}}`)
	}))
	defer upstream.Close()

	service, err := New(st, Config{BaseURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	result, err := service.LookupRoute(context.Background(), "uae1")
	if err != nil {
		t.Fatal(err)
	}
	again, err := service.LookupRoute(context.Background(), "UAE1")
	if err != nil {
		t.Fatal(err)
	}
	if !result.Found || result.Route.Origin.IATA != "DXB" ||
		result.Route.Destination.IATA != "LHR" || again.CacheStatus != "hit" {
		t.Fatalf("route results = %#v, %#v", result, again)
	}
	if requests != 1 {
		t.Fatalf("requests = %d, want 1", requests)
	}
}
