package store

import (
	"path/filepath"
	"testing"
	"time"
)

func TestInsertAndHistory(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	lat := 43.12
	lon := -79.08
	alt := 3200
	rssi := -12.5
	now := time.Now().UTC()
	if err := st.InsertObservation(Observation{
		Hex: "ABC123", Callsign: "TEST123", Latitude: &lat, Longitude: &lon,
		Altitude: &alt, RSSI: &rssi, OnGround: false, SeenAt: now, RawHex: "8d",
	}); err != nil {
		t.Fatal(err)
	}

	points, err := st.History("ABC123", now.Add(-time.Minute), now.Add(time.Minute), 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(points) != 1 {
		t.Fatalf("history length = %d, want 1", len(points))
	}
	if points[0].Latitude == nil || *points[0].Latitude != lat {
		t.Fatalf("latitude = %v, want %f", points[0].Latitude, lat)
	}
	if points[0].RSSI == nil || *points[0].RSSI != rssi {
		t.Fatalf("RSSI = %v, want %f", points[0].RSSI, rssi)
	}
}

func TestMaxDistanceIgnoresUnconfirmedPositionJump(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	now := time.Now().UTC()
	nearLatitude, nearLongitude := 45.8, -73.3
	outlierLatitude, outlierLongitude := 42.8, -69.6
	for _, observation := range []Observation{
		{
			Hex:            "VALID1",
			Latitude:       &nearLatitude,
			Longitude:      &nearLongitude,
			PositionSource: "global",
			SeenAt:         now,
		},
		{
			Hex:            "BAD123",
			Latitude:       &outlierLatitude,
			Longitude:      &outlierLongitude,
			PositionSource: "local",
			SeenAt:         now,
		},
	} {
		if err := st.InsertObservation(observation); err != nil {
			t.Fatal(err)
		}
	}

	distance, err := st.MaxDistanceFrom(45.5, -73.5)
	if err != nil {
		t.Fatal(err)
	}
	if distance > 50 {
		t.Fatalf("max distance = %f, want isolated local position ignored", distance)
	}
	if distance < 30 {
		t.Fatalf("max distance = %f, want confirmed position retained", distance)
	}
}

func TestMaxDistanceDoesNotCapConfirmedReception(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	latitude, longitude := 46.3, -72.6
	if err := st.InsertObservation(Observation{
		Hex:            "FAR123",
		Latitude:       &latitude,
		Longitude:      &longitude,
		PositionSource: "global",
		SeenAt:         time.Now().UTC(),
	}); err != nil {
		t.Fatal(err)
	}

	distance, err := st.MaxDistanceFrom(45.5, -73.5)
	if err != nil {
		t.Fatal(err)
	}
	if distance < 110 {
		t.Fatalf("max distance = %f, want confirmed long-range reception retained", distance)
	}
}

func TestHistoryNormalizesObservationTimesToUTC(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	seenAt := time.Date(
		2026, time.December, 6, 13, 0, 0, 0,
		time.FixedZone("test-offset", -5*60*60),
	)
	if err := st.InsertObservation(Observation{Hex: "ABC123", SeenAt: seenAt}); err != nil {
		t.Fatal(err)
	}

	points, err := st.History("ABC123", seenAt.Add(-time.Minute), seenAt.Add(time.Minute), 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(points) != 1 {
		t.Fatalf("history length = %d, want 1", len(points))
	}
	if points[0].SeenAt.Location() != time.UTC {
		t.Fatalf("location = %s, want UTC", points[0].SeenAt.Location())
	}
	if got := points[0].SeenAt.Format(time.RFC3339); got != "2026-12-06T18:00:00Z" {
		t.Fatalf("seen_at = %s, want ISO 8601 UTC", got)
	}
}

func TestHistoryLimitKeepsNewestPointsInChronologicalOrder(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	now := time.Now().UTC()
	for index := 0; index < 3; index++ {
		latitude := float64(index)
		if err := st.InsertObservation(Observation{
			Hex: "ABC123", Latitude: &latitude, SeenAt: now.Add(time.Duration(index) * time.Second),
		}); err != nil {
			t.Fatal(err)
		}
	}

	points, err := st.History("ABC123", now.Add(-time.Minute), now.Add(time.Minute), 2)
	if err != nil {
		t.Fatal(err)
	}
	if len(points) != 2 {
		t.Fatalf("history length = %d, want 2", len(points))
	}
	if points[0].Latitude == nil || *points[0].Latitude != 1 ||
		points[1].Latitude == nil || *points[1].Latitude != 2 {
		t.Fatalf("history positions = %v, %v; want 1, 2", points[0].Latitude, points[1].Latitude)
	}
}

func TestQueueObservationFlushesOnClose(t *testing.T) {
	path := filepath.Join(t.TempDir(), "test.db")
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC()
	for index := 0; index < 300; index++ {
		if err := st.QueueObservation(Observation{
			Hex:    "ABC123",
			SeenAt: now.Add(time.Duration(index) * time.Millisecond),
		}); err != nil {
			_ = st.Close()
			t.Fatal(err)
		}
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	points, err := reopened.History("ABC123", now.Add(-time.Second), now.Add(time.Second), 1000)
	if err != nil {
		t.Fatal(err)
	}
	if len(points) != 300 {
		t.Fatalf("flushed history length = %d, want 300", len(points))
	}
}

func TestHistoriesKeepsLatestPointsPerAircraft(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	now := time.Now().UTC()
	for index := 0; index < 3; index++ {
		latitude := float64(index)
		for _, hexCode := range []string{"ABC123", "DEF456"} {
			if err := st.InsertObservation(Observation{
				Hex: hexCode, Latitude: &latitude,
				SeenAt: now.Add(time.Duration(index) * time.Second),
			}); err != nil {
				t.Fatal(err)
			}
		}
	}
	tracks, err := st.Histories(
		[]string{"ABC123", "DEF456", "MISSING"},
		now.Add(-time.Minute),
		now.Add(time.Minute),
		2,
	)
	if err != nil {
		t.Fatal(err)
	}
	for _, hexCode := range []string{"ABC123", "DEF456"} {
		track := tracks[hexCode]
		if len(track) != 2 || *track[0].Latitude != 1 || *track[1].Latitude != 2 {
			t.Fatalf("%s track = %#v, want newest two points in chronological order", hexCode, track)
		}
	}
	if missing := tracks["MISSING"]; missing == nil || len(missing) != 0 {
		t.Fatalf("missing track = %#v, want empty slice", missing)
	}
}

func TestAtReturnsLatestNonStaleAircraftState(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	now := time.Now().UTC()
	olderLatitude := 45.0
	newerLatitude := 45.5
	staleLatitude := 44.0
	for _, observation := range []Observation{
		{Hex: "ABC123", Latitude: &olderLatitude, SeenAt: now.Add(-3 * time.Minute)},
		{Hex: "ABC123", Latitude: &newerLatitude, SeenAt: now.Add(-time.Minute)},
		{Hex: "OLD123", Latitude: &staleLatitude, SeenAt: now.Add(-10 * time.Minute)},
	} {
		if err := st.InsertObservation(observation); err != nil {
			t.Fatal(err)
		}
	}

	points, err := st.At(now, 2*time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	if len(points) != 1 {
		t.Fatalf("snapshot length = %d, want 1", len(points))
	}
	if points[0].Hex != "ABC123" || points[0].Latitude == nil || *points[0].Latitude != newerLatitude {
		t.Fatalf("snapshot point = %#v", points[0])
	}
}

func TestStorageStatsEstimateRetention(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	now := time.Now().UTC()
	for index := 0; index < 10; index++ {
		if err := st.InsertObservation(Observation{
			Hex: "ABC123", SeenAt: now.Add(time.Duration(index) * time.Minute),
		}); err != nil {
			t.Fatal(err)
		}
	}

	stats, err := st.StorageStats(24, 10*1024*1024*1024)
	if err != nil {
		t.Fatal(err)
	}
	if stats.Observations != 10 || stats.AverageObservationBytes <= 0 {
		t.Fatalf("stats = %#v", stats)
	}
	if stats.EstimatedRetentionBytes <= stats.LiveBytes {
		t.Fatalf("estimated retention = %d, live bytes = %d", stats.EstimatedRetentionBytes, stats.LiveBytes)
	}
}

func TestPruneEnforcesSizeLimit(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	now := time.Now().UTC()
	for index := 0; index < 100; index++ {
		seenAt := now.Add(time.Duration(index) * time.Second)
		if err := st.InsertObservation(Observation{
			Hex:    "ABC123",
			RawHex: string(make([]byte, 4096)),
			SeenAt: seenAt,
		}); err != nil {
			t.Fatal(err)
		}
	}
	st.prune(32 * 1024)

	points, err := st.History("ABC123", now.Add(-24*time.Hour), now.Add(time.Hour), 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(points) >= 100 {
		t.Fatalf("remaining points = %#v", points)
	}
}
