package adsb

import (
	"encoding/hex"
	"math"
	"testing"
	"time"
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
	dLatitude := 360.0 / float64(60-format)
	latitudeFraction := positiveMod(latitude/dLatitude, 1)
	latitudeRaw := math.Floor(latitudeFraction * 131072)

	latitudeZoneCount := cprNL(latitude) - float64(format)
	longitudeFraction := positiveMod(longitude/(360.0/latitudeZoneCount), 1)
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
