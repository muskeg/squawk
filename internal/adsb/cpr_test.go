package adsb

import (
	"encoding/hex"
	"math"
	"testing"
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

func encodeCPR(latitude, longitude float64, format int) (float64, float64) {
	dLatitude := 360.0 / float64(60-format)
	latitudeFraction := positiveMod(latitude/dLatitude, 1)
	latitudeRaw := math.Floor(latitudeFraction * 131072)

	latitudeZoneCount := cprNL(latitude) - float64(format)
	longitudeFraction := positiveMod(longitude/(360.0/latitudeZoneCount), 1)
	longitudeRaw := math.Floor(longitudeFraction * 131072)
	return latitudeRaw, longitudeRaw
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
