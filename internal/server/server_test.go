package server

import (
	"encoding/json"
	"image/png"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/muskeg/squawk/internal/adsb"
	"github.com/muskeg/squawk/internal/store"
)

func TestTinyDisplayReturnsPNG(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	handler := New(adsb.NewTracker(), st, Config{TinyPNGMapPath: filepath.Join("..", "..", "frontend", "public", "pixel-maps", "montreal-tiny.png")})
	request := httptest.NewRequest(http.MethodGet, "/tiny", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	if got := response.Header().Get("Content-Type"); got != "image/png" {
		t.Fatalf("Content-Type = %q, want image/png", got)
	}
	if got := response.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
	image, err := png.Decode(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	if got := image.Bounds(); got.Dx() != 320 || got.Dy() != 240 {
		t.Fatalf("PNG size = %dx%d, want 320x240", got.Dx(), got.Dy())
	}
}

func TestTinyDisplayReturnsRequestedNativeSize(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	handler := New(adsb.NewTracker(), st, Config{TinyPNGMapPath: filepath.Join("..", "..", "frontend", "public", "pixel-maps", "montreal-tiny.png")})
	request := httptest.NewRequest(http.MethodGet, "/tiny?width=160&height=120", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	image, err := png.Decode(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	if got := image.Bounds(); got.Dx() != 160 || got.Dy() != 120 {
		t.Fatalf("PNG size = %dx%d, want 160x120", got.Dx(), got.Dy())
	}
}

func TestTinyDisplayRejectsInvalidDimensions(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	handler := New(adsb.NewTracker(), st, Config{})
	request := httptest.NewRequest(http.MethodGet, "/tiny?width=0&height=120", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)

	if response.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", response.Code)
	}
}

func TestTinyMarkerSizeDefaultsToResolutionScale(t *testing.T) {
	request := httptest.NewRequest(http.MethodGet, "/tiny?width=160&height=120", nil)
	size, err := tinyMarkerSize(request, 160, 120)
	if err != nil {
		t.Fatal(err)
	}
	if size != 12 {
		t.Fatalf("marker size = %d, want 12", size)
	}
}

func TestTinyMarkerSizeSupportsEndpointParameter(t *testing.T) {
	request := httptest.NewRequest(http.MethodGet, "/tiny?width=160&height=120&marker_size=8", nil)
	size, err := tinyMarkerSize(request, 160, 120)
	if err != nil {
		t.Fatal(err)
	}
	if size != 8 {
		t.Fatalf("marker size = %d, want 8", size)
	}
}

func TestTinyDisplayRejectsInvalidMarkerSize(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	handler := New(adsb.NewTracker(), st, Config{})
	request := httptest.NewRequest(http.MethodGet, "/tiny?width=160&height=120&marker_size=0", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)

	if response.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", response.Code)
	}
}

func TestAircraftAtTimestampUsesStoredSnapshot(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	at := time.Now().UTC().Add(-time.Hour)
	latitude, longitude := 45.5, -73.6
	if err := st.InsertObservation(store.Observation{
		Hex: "ABC123", Latitude: &latitude, Longitude: &longitude, SeenAt: at,
	}); err != nil {
		t.Fatal(err)
	}
	handler := New(adsb.NewTracker(), st, Config{
		StaleAfter: 2 * time.Minute,
	})

	request := httptest.NewRequest(http.MethodGet,
		"/api/aircraft?at="+at.Add(time.Minute).Format(time.RFC3339), nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var payload struct {
		Historical bool                 `json:"historical"`
		Aircraft   []store.HistoryPoint `json:"aircraft"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	if !payload.Historical || len(payload.Aircraft) != 1 || payload.Aircraft[0].Hex != "ABC123" {
		t.Fatalf("payload = %#v", payload)
	}
}

func TestHistoryRejectsInvalidRange(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	handler := New(adsb.NewTracker(), st, Config{})

	request := httptest.NewRequest(http.MethodGet,
		"/api/aircraft/ABC123?from=2026-01-02T00:00:00Z&to=2026-01-01T00:00:00Z", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", response.Code)
	}
}

func TestTracksReturnsRequestedAircraftInOneResponse(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	now := time.Now().UTC()
	for _, hexCode := range []string{"ABC123", "DEF456"} {
		if err := st.InsertObservation(store.Observation{Hex: hexCode, SeenAt: now}); err != nil {
			t.Fatal(err)
		}
	}
	handler := New(adsb.NewTracker(), st, Config{})
	request := httptest.NewRequest(http.MethodGet,
		"/api/tracks?hex=abc123,def456&limit=100", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var payload struct {
		Tracks map[string][]store.HistoryPoint `json:"tracks"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	if len(payload.Tracks["ABC123"]) != 1 || len(payload.Tracks["DEF456"]) != 1 {
		t.Fatalf("tracks = %#v", payload.Tracks)
	}
}

func TestTracksCanReturnAllAircraft(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	now := time.Now().UTC()
	for _, hexCode := range []string{"ABC123", "DEF456"} {
		if err := st.InsertObservation(store.Observation{Hex: hexCode, SeenAt: now}); err != nil {
			t.Fatal(err)
		}
	}
	handler := New(adsb.NewTracker(), st, Config{})
	request := httptest.NewRequest(http.MethodGet, "/api/tracks?all=true&limit=100", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var payload struct {
		Tracks map[string][]store.HistoryPoint `json:"tracks"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	if len(payload.Tracks["ABC123"]) != 1 || len(payload.Tracks["DEF456"]) != 1 {
		t.Fatalf("tracks = %#v", payload.Tracks)
	}
}

func TestReceiverReturnsStationTotals(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	tracker := adsb.NewTracker(adsb.Reference{Latitude: 45.5, Longitude: -73.5})
	handler := New(tracker, st, Config{
		BeastHost:   "receiver.local",
		BeastPort:   "30005",
		ReceiverLat: 45.5,
		ReceiverLon: -73.5,
	})
	request := httptest.NewRequest(http.MethodGet, "/api/receiver", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var payload struct {
		Host          string  `json:"host"`
		Port          string  `json:"port"`
		MaxDistanceKm float64 `json:"max_distance_km"`
		Messages      uint64  `json:"messages"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	if payload.Host != "receiver.local" || payload.Port != "30005" {
		t.Fatalf("receiver address = %s:%s", payload.Host, payload.Port)
	}
	if payload.MaxDistanceKm != 0 || payload.Messages != 0 {
		t.Fatalf("initial totals = %f km, %d messages", payload.MaxDistanceKm, payload.Messages)
	}
}

func TestReceiverUsesMaximumDistanceFromStoredHistory(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	latitude, longitude := 45.9, -73.3
	if err := st.InsertObservation(store.Observation{
		Hex:            "ABC123",
		Latitude:       &latitude,
		Longitude:      &longitude,
		PositionSource: "global",
		SeenAt:         time.Now().UTC(),
	}); err != nil {
		t.Fatal(err)
	}
	handler := New(adsb.NewTracker(), st, Config{
		ReceiverLat: 45.5,
		ReceiverLon: -73.5,
	})
	response := httptest.NewRecorder()
	handler.ServeHTTP(
		response,
		httptest.NewRequest(http.MethodGet, "/api/receiver", nil),
	)
	var payload struct {
		MaxDistanceKm float64 `json:"max_distance_km"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	if payload.MaxDistanceKm < 45 || payload.MaxDistanceKm > 50 {
		t.Fatalf("max distance = %f, want stored distance near 47 km", payload.MaxDistanceKm)
	}
}

func TestReceiverIgnoresIncoherentStoredPositionJump(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	coordinates := [][2]float64{
		{45.6, -73.5},
		{49.7, -73.5},
		{45.61, -73.5},
	}
	now := time.Now().UTC()
	for index, coordinate := range coordinates {
		latitude, longitude := coordinate[0], coordinate[1]
		if err := st.InsertObservation(store.Observation{
			Hex:       "BAD123",
			Latitude:  &latitude,
			Longitude: &longitude,
			SeenAt:    now.Add(time.Duration(index) * time.Second),
		}); err != nil {
			t.Fatal(err)
		}
	}
	handler := New(adsb.NewTracker(), st, Config{
		ReceiverLat: 45.5,
		ReceiverLon: -73.5,
	})
	response := httptest.NewRecorder()
	handler.ServeHTTP(
		response,
		httptest.NewRequest(http.MethodGet, "/api/receiver", nil),
	)
	var payload struct {
		MaxDistanceKm float64 `json:"max_distance_km"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	if payload.MaxDistanceKm > 15 {
		t.Fatalf("max distance = %f, want incoherent jump ignored", payload.MaxDistanceKm)
	}
}
