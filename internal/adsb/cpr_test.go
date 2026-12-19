package adsb

import (
	"encoding/hex"
	"math"
	"path/filepath"
	"testing"
	"time"

	"github.com/muskeg/squawk/internal/store"
)

func TestDecodeGlobalMontreal(t *testing.T) {
	latitude, longitude := 45.5017, -73.5673
	evenLat, evenLon := encodeCPR(latitude, longitude, 0)
	oddLat, oddLon := encodeCPR(latitude, longitude, 1)

	lat, lon, ok := decodeGlobal(evenLat, evenLon, oddLat, oddLon, true)
	if !ok {
		t.Fatal("expected CPR pair to decode")
	}
	if math.Abs(lat-latitude) > 0.001 || math.Abs(lon-longitude) > 0.001 {
		t.Fatalf("global position = %.5f, %.5f", lat, lon)
	}
}

func TestDecodeGlobalSouthernHemisphere(t *testing.T) {
	latitude, longitude := -33.8688, 151.2093
	evenLat, evenLon := encodeCPR(latitude, longitude, 0)
	oddLat, oddLon := encodeCPR(latitude, longitude, 1)

	lat, lon, ok := decodeGlobal(evenLat, evenLon, oddLat, oddLon, true)
	if !ok || math.Abs(lat-latitude) > 0.001 || math.Abs(lon-longitude) > 0.001 {
		t.Fatalf("global position = %.5f, %.5f, ok=%v", lat, lon, ok)
	}
}

func TestKnownEuropeCprFrames(t *testing.T) {
	even := decodeHexMessage(t, "8D40058B58C901375147EFD09357")
	odd := decodeHexMessage(t, "8D40058B58C904A87F402D3B8C59")

	if even.CPREvenLat == nil || even.CPREven == nil {
		t.Fatal("even frame did not decode CPR fields")
	}
	if odd.CPROddLat == nil || odd.CPROdd == nil {
		t.Fatal("odd frame did not decode CPR fields")
	}

	latEven, lonEven, ok := decodeWithReference(0, *even.CPREvenLat, *even.CPREven, 49.0, 6.0)
	if !ok {
		t.Fatal("even frame did not decode with reference")
	}
	if math.Abs(latEven-49.82410) > 0.001 || math.Abs(lonEven-6.06785) > 0.001 {
		t.Fatalf("even position = %.5f, %.5f", latEven, lonEven)
	}

	latOdd, lonOdd, ok := decodeWithReference(1, *odd.CPROddLat, *odd.CPROdd, 49.0, 6.0)
	if !ok {
		t.Fatal("odd frame did not decode with reference")
	}
	if math.Abs(latOdd-49.81755) > 0.001 || math.Abs(lonOdd-6.08442) > 0.001 {
		t.Fatalf("odd position = %.5f, %.5f", latOdd, lonOdd)
	}
}

func TestGlobalCPRRequiresFramesWithinTenSeconds(t *testing.T) {
	latitude, longitude := 45.5017, -73.5673
	evenLat, evenLon := encodeCPR(latitude, longitude, 0)
	oddLat, oddLon := encodeCPR(latitude, longitude, 1)

	for _, test := range []struct {
		name string
		gap  time.Duration
		want bool
	}{
		{name: "exactly ten seconds", gap: 10 * time.Second, want: true},
		{name: "over ten seconds", gap: 10*time.Second + time.Nanosecond, want: false},
	} {
		t.Run(test.name, func(t *testing.T) {
			tracker := NewTracker()
			aircraft := &Aircraft{Hex: "ABC123"}
			start := time.Date(2026, time.January, 1, 0, 0, 0, 0, time.UTC)

			_, _, source := tracker.decodePosition(aircraft, Decoded{
				CPREvenLat: float64Pointer(evenLat),
				CPREven:    float64Pointer(evenLon),
			}, start)
			if source != "" {
				t.Fatalf("single frame source = %q, want no position", source)
			}

			lat, lon, source := tracker.decodePosition(aircraft, Decoded{
				CPROddLat: float64Pointer(oddLat),
				CPROdd:    float64Pointer(oddLon),
			}, start.Add(test.gap))
			if (source == "global") != test.want {
				t.Fatalf("source = %q, want global=%v", source, test.want)
			}
			if test.want && (math.Abs(lat-latitude) > 0.001 || math.Abs(lon-longitude) > 0.001) {
				t.Fatalf("global position = %.5f, %.5f", lat, lon)
			}
		})
	}
}

func TestEstablishedTrackUsesLocalCPRWithoutReceiverReference(t *testing.T) {
	aircraftLat, aircraftLon := 45.5000, -73.5600
	start := time.Date(2026, time.January, 1, 0, 0, 0, 0, time.UTC)

	for _, format := range []int{0, 1} {
		t.Run(map[int]string{0: "even", 1: "odd"}[format], func(t *testing.T) {
			latitude, longitude := 45.6000, -73.4600
			latRaw, lonRaw := encodeCPR(latitude, longitude, format)
			decoded := Decoded{}
			if format == 0 {
				decoded.CPREvenLat = float64Pointer(latRaw)
				decoded.CPREven = float64Pointer(lonRaw)
			} else {
				decoded.CPROddLat = float64Pointer(latRaw)
				decoded.CPROdd = float64Pointer(lonRaw)
			}
			aircraft := &Aircraft{
				Hex:            "ABC123",
				Latitude:       float64Pointer(aircraftLat),
				Longitude:      float64Pointer(aircraftLon),
				LastPositionAt: start,
			}

			lat, lon, source := NewTracker().decodePosition(aircraft, decoded, start.Add(20*time.Minute))
			if source != "local" {
				t.Fatalf("source = %q, want local", source)
			}
			if math.Abs(lat-latitude) > 0.001 || math.Abs(lon-longitude) > 0.001 {
				t.Fatalf("local position = %.5f, %.5f", lat, lon)
			}
		})
	}
}

func TestSurfacePositionUsesSurfaceCPRGrid(t *testing.T) {
	for _, test := range []struct {
		name                string
		latitude, longitude float64
	}{
		{"north", 45.5017, -73.5673},
		{"south", -33.8688, 151.2093},
		{"antimeridian", 35.0, -179.999},
	} {
		t.Run(test.name, func(t *testing.T) {
			tracker := NewTracker(Reference{Latitude: test.latitude, Longitude: test.longitude})
			aircraft := &Aircraft{OnGround: true}
			for format := 0; format < 2; format++ {
				latRaw, lonRaw := encodeSurfaceCPR(test.latitude, test.longitude, format)
				decoded := Decoded{}
				if format == 0 {
					decoded.CPREvenLat, decoded.CPREven = &latRaw, &lonRaw
				} else {
					decoded.CPROddLat, decoded.CPROdd = &latRaw, &lonRaw
				}
				lat, lon, source := tracker.decodePosition(aircraft, decoded, time.Now())
				if source != "local" || haversineKm(lat, lon, test.latitude, test.longitude) > 0.01 {
					t.Fatalf("surface position = %.5f, %.5f, source=%q", lat, lon, source)
				}
			}
		})
	}
}

func TestSurfaceAndAirborneCPRPairsAreNotMixed(t *testing.T) {
	tracker := NewTracker()
	aircraft := &Aircraft{OnGround: true}
	now := time.Now()
	surfaceLat, surfaceLon := encodeSurfaceCPR(45.5, -73.5, 0)
	tracker.decodePosition(aircraft, Decoded{CPREvenLat: &surfaceLat, CPREven: &surfaceLon}, now)

	aircraft.OnGround = false
	airLat, airLon := encodeCPR(45.5, -73.5, 1)
	_, _, source := tracker.decodePosition(aircraft, Decoded{CPROddLat: &airLat, CPROdd: &airLon}, now.Add(time.Second))
	if source != "" || aircraft.EvenCPRLat != nil {
		t.Fatalf("mixed CPR pair produced source %q", source)
	}

	aircraft.OnGround = true
	_, _, source = tracker.decodePosition(aircraft, Decoded{CPREvenLat: &surfaceLat, CPREven: &surfaceLon}, now.Add(2*time.Second))
	if source != "" || aircraft.OddCPRLat != nil {
		t.Fatalf("mixed CPR pair after landing produced source %q", source)
	}
}

func TestSurfaceCPRPairRequiresReference(t *testing.T) {
	tracker := NewTracker()
	aircraft := &Aircraft{OnGround: true}
	for format := 0; format < 2; format++ {
		lat, lon := encodeSurfaceCPR(45.5, -73.5, format)
		decoded := Decoded{}
		if format == 0 {
			decoded.CPREvenLat, decoded.CPREven = &lat, &lon
		} else {
			decoded.CPROddLat, decoded.CPROdd = &lat, &lon
		}
		if _, _, source := tracker.decodePosition(aircraft, decoded, time.Now()); source != "" {
			t.Fatalf("surface CPR without a reference produced %q position", source)
		}
	}
}

func TestSurfacePositionsDoNotDistortCoverage(t *testing.T) {
	latitude, longitude, rssi := 45.5017, -73.5673, -15.0
	tracker := NewTracker(Reference{Latitude: latitude, Longitude: longitude})
	aircraft := &Aircraft{
		Latitude:          &latitude,
		Longitude:         &longitude,
		RSSI:              &rssi,
		HasGlobalPosition: true,
		OnGround:          true,
	}
	now := time.Now()
	for format := 0; format < 2; format++ {
		latRaw, lonRaw := encodeSurfaceCPR(latitude, longitude, format)
		decoded := Decoded{}
		if format == 0 {
			decoded.CPREvenLat, decoded.CPREven = &latRaw, &lonRaw
		} else {
			decoded.CPROddLat, decoded.CPROdd = &latRaw, &lonRaw
		}
		lat, lon, source := tracker.decodePosition(aircraft, decoded, now.Add(time.Duration(format)*time.Second))
		if source == "" {
			t.Fatal("surface position was not decoded")
		}
		tracker.noteCoverage(aircraft, lat, lon)
	}
	stats := tracker.ReceiverStats()
	if len(stats.Coverage) == 0 || stats.MaxDistanceKm > 0.01 {
		t.Fatalf("surface coverage = %+v, max distance = %f km", stats.Coverage, stats.MaxDistanceKm)
	}
}

func TestImplausibleGlobalFixesWaitForPositionExpiry(t *testing.T) {
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	latitude, longitude, rssi := 45.5, -73.5, -10.0
	tracker := NewTracker(Reference{Latitude: latitude, Longitude: longitude})
	tracker.SetPositionStaleAfter(10 * time.Second)
	aircraft := &Aircraft{
		Latitude: &latitude, Longitude: &longitude, RSSI: &rssi,
		PositionSeenAt: start, LastPositionAt: start, HasGlobalPosition: true,
	}
	evenLat, evenLon := encodeCPR(0, 0, 0)
	oddLat, oddLon := encodeCPR(0, 0, 1)
	even := Decoded{CPREvenLat: &evenLat, CPREven: &evenLon}
	odd := Decoded{CPROddLat: &oddLat, CPROdd: &oddLon}
	for i := 1; i <= 8; i++ {
		message := even
		if i%2 == 0 {
			message = odd
		}
		lat, lon, source := tracker.decodePosition(aircraft, message, start.Add(time.Duration(i)*time.Second))
		if source != "" {
			t.Fatalf("implausible fix %d accepted: %.4f, %.4f (%s)", i, lat, lon, source)
		}
	}
	if stats := tracker.ReceiverStats(); len(stats.Coverage) != 0 {
		t.Fatalf("rejected fixes affected coverage: %+v", stats.Coverage)
	}
	now := start.Add(11 * time.Second)
	tracker.expirePosition(aircraft, now)
	if _, _, source := tracker.decodePosition(aircraft, even, now); source != "" {
		t.Fatalf("stale track reacquired ambiguous local fix: %s", source)
	}
	lat, lon, source := tracker.decodePosition(aircraft, odd, now.Add(time.Second))
	if source != "global" || haversineKm(lat, lon, 0, 0) > 0.01 {
		t.Fatalf("did not reacquire global position: %.4f, %.4f (%s)", lat, lon, source)
	}
}

func TestStalePositionExpiresDespiteOtherMessages(t *testing.T) {
	tracker := NewTracker()
	tracker.SetPositionStaleAfter(10 * time.Second)
	latitude, longitude := 45.5, -73.5
	seen := time.Now().Add(-11 * time.Second)
	tracker.aircraft["C0618C"] = &Aircraft{
		Hex: "C0618C", Latitude: &latitude, Longitude: &longitude,
		PositionSeenAt: seen, LastPositionAt: seen, SeenAt: time.Now(),
	}
	if snapshot := tracker.Snapshot(); snapshot[0].Latitude != nil || tracker.PositionedCount() != 0 {
		t.Fatal("stale position remains visible")
	}
	message, err := hex.DecodeString("8DC0618C2340F171C70820FC4CB9")
	if err != nil {
		t.Fatal(err)
	}
	tracker.Process(message, nil)
	aircraft, _ := tracker.Get("C0618C")
	if aircraft.Latitude != nil || aircraft.PositionSource != "" || !aircraft.AwaitGlobalPosition {
		t.Fatalf("non-position message retained stale position: %+v", aircraft)
	}
}

func TestMessageSnapshotsPreservePositionAge(t *testing.T) {
	for _, test := range []struct {
		name string
		age  time.Duration
		want bool
	}{
		{"fresh", 5 * time.Second, true},
		{"expired", 15 * time.Second, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "test.db")
			st, err := store.Open(path)
			if err != nil {
				t.Fatal(err)
			}
			tracker := NewTracker()
			tracker.SetPositionStaleAfter(10 * time.Second)
			latitude, longitude := 45.5, -73.5
			seen := time.Now().UTC().Add(-test.age)
			tracker.aircraft["C0618C"] = &Aircraft{
				Hex: "C0618C", Latitude: &latitude, Longitude: &longitude,
				PositionSeenAt: seen, LastPositionAt: seen, PositionSource: "global",
			}
			message, err := hex.DecodeString("8DC0618C2340F171C70820FC4CB9")
			if err != nil {
				t.Fatal(err)
			}
			tracker.Process(message, st)
			if err := st.Close(); err != nil {
				t.Fatal(err)
			}
			st, err = store.Open(path)
			if err != nil {
				t.Fatal(err)
			}
			defer st.Close()
			points, err := st.History("C0618C", seen.Add(-time.Minute), time.Now().Add(time.Minute), 10)
			if err != nil || len(points) != 1 || (points[0].Latitude != nil) != test.want {
				t.Fatalf("stored points = %+v, error=%v", points, err)
			}
			if test.want && (points[0].PositionSeenAt == nil || !points[0].PositionSeenAt.Equal(seen)) {
				t.Fatalf("stored position time = %v, want %s", points[0].PositionSeenAt, seen)
			}
		})
	}
}

func TestRejectedGlobalFixDoesNotBecomeValidAsSpeedWindowWidens(t *testing.T) {
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	latitude, longitude := 45.5, -73.5
	tracker := NewTracker(Reference{Latitude: latitude, Longitude: longitude})
	tracker.SetPositionStaleAfter(30 * time.Second)
	aircraft := &Aircraft{
		Latitude: &latitude, Longitude: &longitude,
		PositionSeenAt: start, LastPositionAt: start,
	}
	evenLat, evenLon := encodeCPR(45.55, longitude, 0)
	oddLat, oddLon := encodeCPR(45.55, longitude, 1)
	even := Decoded{CPREvenLat: &evenLat, CPREven: &evenLon}
	odd := Decoded{CPROddLat: &oddLat, CPROdd: &oddLon}
	for i := 1; i <= 25; i++ {
		message := even
		if i%2 == 0 {
			message = odd
		}
		if _, _, source := tracker.decodePosition(aircraft, message, start.Add(time.Duration(i)*time.Second)); source != "" {
			t.Fatalf("rejected jump accepted after %d seconds as %q", i, source)
		}
	}
	now := start.Add(31 * time.Second)
	tracker.expirePosition(aircraft, now)
	tracker.decodePosition(aircraft, even, now)
	lat, lon, source := tracker.decodePosition(aircraft, odd, now.Add(time.Second))
	if source != "global" || haversineKm(lat, lon, 45.55, longitude) > 0.01 {
		t.Fatalf("expired track did not recover: %.4f, %.4f (%s)", lat, lon, source)
	}
}

func TestValidGlobalFixClearsRejectedJump(t *testing.T) {
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	latitude, longitude := 45.5, -73.5
	tracker := NewTracker(Reference{Latitude: latitude, Longitude: longitude})
	aircraft := &Aircraft{Latitude: &latitude, Longitude: &longitude, PositionSeenAt: start, LastPositionAt: start}
	badEvenLat, badEvenLon := encodeCPR(45.6, longitude, 0)
	badOddLat, badOddLon := encodeCPR(45.6, longitude, 1)
	tracker.decodePosition(aircraft, Decoded{CPREvenLat: &badEvenLat, CPREven: &badEvenLon}, start.Add(time.Second))
	tracker.decodePosition(aircraft, Decoded{CPROddLat: &badOddLat, CPROdd: &badOddLon}, start.Add(2*time.Second))
	if !aircraft.RejectedGlobal {
		t.Fatal("expected global jump to be rejected")
	}
	goodEvenLat, goodEvenLon := encodeCPR(latitude, longitude, 0)
	goodOddLat, goodOddLon := encodeCPR(latitude, longitude, 1)
	tracker.decodePosition(aircraft, Decoded{CPREvenLat: &goodEvenLat, CPREven: &goodEvenLon}, start.Add(3*time.Second))
	lat, lon, source := tracker.decodePosition(aircraft, Decoded{CPROddLat: &goodOddLat, CPROdd: &goodOddLon}, start.Add(4*time.Second))
	if source != "global" || aircraft.RejectedGlobal || haversineKm(lat, lon, latitude, longitude) > 0.01 {
		t.Fatalf("valid global fix did not clear rejection: %.4f, %.4f (%s)", lat, lon, source)
	}
}

func TestPositionPlausibleRejectsImplausibleSpeed(t *testing.T) {
	start := time.Date(2026, time.January, 1, 0, 0, 0, 0, time.UTC)
	aircraft := &Aircraft{
		Latitude:       float64Pointer(45.0),
		Longitude:      float64Pointer(-73.0),
		LastPositionAt: start,
	}
	tracker := NewTracker()

	if tracker.positionPlausible(aircraft, 45.1, -73.0, start.Add(time.Second)) {
		t.Fatal("accepted an implied speed above 1200 km/h")
	}
	if !tracker.positionPlausible(aircraft, 45.1, -73.0, start.Add(time.Minute)) {
		t.Fatal("rejected an implied speed below 1200 km/h")
	}
}

func TestPositionPlausibleUsesReportedSpeed(t *testing.T) {
	start := time.Date(2026, time.January, 1, 0, 0, 0, 0, time.UTC)
	slow := 250.0
	aircraft := &Aircraft{
		Latitude:       float64Pointer(45.0),
		Longitude:      float64Pointer(-73.0),
		LastPositionAt: start,
		Speed:          &slow,
	}
	tracker := NewTracker()

	// ~5.5 km in 10 s is 2000 km/h: rejected for a 250 km/h aircraft.
	if tracker.positionPlausible(aircraft, 45.05, -73.0, start.Add(10*time.Second)) {
		t.Fatal("accepted a jump far beyond the reported speed")
	}
	if !tracker.positionPlausible(aircraft, 45.01, -73.0, start.Add(10*time.Second)) {
		t.Fatal("rejected movement consistent with the reported speed")
	}
	aircraft.OnGround = true
	if tracker.positionPlausible(aircraft, 45.02, -73.0, start.Add(10*time.Second)) {
		t.Fatal("accepted a ground jump above the taxi speed bound")
	}
}

func encodeCPR(latitude, longitude float64, format int) (float64, float64) {
	return encodeCPRWithSpan(latitude, longitude, format, 360)
}

func encodeSurfaceCPR(latitude, longitude float64, format int) (float64, float64) {
	return encodeCPRWithSpan(latitude, longitude, format, 90)
}

func encodeCPRWithSpan(latitude, longitude float64, format int, span float64) (float64, float64) {
	dLatitude := span / float64(60-format)
	latitudeFraction := positiveMod(latitude/dLatitude, 1)
	latitudeRaw := math.Floor(latitudeFraction * 131072)

	latitudeZoneCount := cprNL(latitude) - float64(format)
	longitudeFraction := positiveMod(longitude/(span/latitudeZoneCount), 1)
	longitudeRaw := math.Floor(longitudeFraction * 131072)
	return latitudeRaw, longitudeRaw
}

func float64Pointer(value float64) *float64 {
	return &value
}

func decodeHexMessage(t *testing.T, hexValue string) Decoded {
	t.Helper()
	message, err := hex.DecodeString(hexValue)
	if err != nil {
		t.Fatal(err)
	}
	decoded, ok := Decode(message)
	if !ok {
		t.Fatal("frame did not decode")
	}
	return decoded
}
