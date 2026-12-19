package adsb

import (
	"encoding/hex"
	"math"
	"os"
	"testing"
)

func TestDecodeAircraftIdentity(t *testing.T) {
	message := []byte{
		0x8d, 0x45, 0x48, 0x93, 0x20, 0xe4, 0x10, 0x6c, 0xd9, 0x2c, 0x00, 0x00, 0x00, 0x00,
	}
	decoded, ok := Decode(message)
	if !ok {
		t.Fatal("expected ADS-B message to decode")
	}
	if decoded.Hex != "454893" {
		t.Fatalf("ICAO = %s, want 454893", decoded.Hex)
	}
}

func TestDecodeCapturedAircraftIdentity(t *testing.T) {
	message, err := hex.DecodeString("8DC0618C2340F171C70820FC4CB9")
	if err != nil {
		t.Fatal(err)
	}
	decoded, ok := Decode(message)
	if !ok {
		t.Fatal("expected captured frame to decode")
	}
	if decoded.Hex != "C0618C" || decoded.Callsign != "POE110" || decoded.Category != 35 {
		t.Fatalf("identity = %s/%q category %d", decoded.Hex, decoded.Callsign, decoded.Category)
	}
}

func TestConsumeBeastModeSFrame(t *testing.T) {
	frame := []byte{
		0x1a, 0x33,
		0, 0, 0, 0, 0, 0,
		0xff,
		0x8d, 0x45, 0x48, 0x93, 0x20, 0xe4, 0x10, 0x6c,
		0xd9, 0x2c, 0x00, 0x00, 0x00, 0x00,
	}
	remaining := consumeBeast(frame, NewTracker(), nil)
	if len(remaining) != 0 {
		t.Fatalf("remaining = %d bytes, want 0", len(remaining))
	}
}

func TestConsumeBeastModeSFrameKeepsRSSI(t *testing.T) {
	message, err := hex.DecodeString("8DC0618C2340F171C70820FC4CB9")
	if err != nil {
		t.Fatal(err)
	}
	header := []byte{0x1a, 0x33, 0, 0, 0, 0, 0, 0, 0x80}
	frame := append(header, message...)
	tracker := NewTracker()
	consumeBeast(frame, tracker, nil)
	aircraft, ok := tracker.Get("C0618C")
	if !ok || aircraft.RSSI == nil {
		t.Fatal("signal level was not retained")
	}
	want := 10 * math.Log10(128.0/255)
	if math.Abs(*aircraft.RSSI-want) > 0.0001 {
		t.Fatalf("RSSI = %f, want %f", *aircraft.RSSI, want)
	}
}

func TestConsumeBeastEscapedModeSFrame(t *testing.T) {
	message, err := hex.DecodeString("8D40058B58C901375147EFD09357")
	if err != nil {
		t.Fatal(err)
	}
	escapedMessage := encodeEscapedBeast(message)
	tracker := NewTracker(Reference{Latitude: 49, Longitude: 6})

	remaining := consumeBeast(append([]byte{0x1a, 0x33}, escapedMessage...), tracker, nil)
	if len(remaining) != 0 {
		t.Fatalf("remaining = %d bytes", len(remaining))
	}
	if tracker.PositionedCount() != 1 {
		t.Fatalf("positioned aircraft = %d, want 1", tracker.PositionedCount())
	}
}

func TestConsumeCapturedFeedPopulatesAircraft(t *testing.T) {
	feed, err := os.ReadFile("testdata/beast/live-capture.bin")
	if err != nil {
		t.Fatal(err)
	}
	tracker := NewTracker(Reference{Latitude: 45.5017, Longitude: -73.5673})
	if remaining := consumeBeast(feed, tracker, nil); len(remaining) != 0 {
		t.Fatalf("capture left %d unparsed bytes", len(remaining))
	}
	aircraft, ok := tracker.Get("C0618C")
	if !ok {
		t.Fatal("captured aircraft was not tracked")
	}
	if aircraft.Callsign != "POE110" {
		t.Fatalf("callsign = %q, want POE110", aircraft.Callsign)
	}
	if aircraft.Category != 35 {
		t.Fatalf("category = %d, want A3/35", aircraft.Category)
	}
	if aircraft.Altitude == nil || aircraft.Speed == nil || aircraft.Heading == nil {
		t.Fatalf("missing motion fields: altitude=%v speed=%v heading=%v", aircraft.Altitude, aircraft.Speed, aircraft.Heading)
	}
	if aircraft.ADSBVersion == nil {
		t.Fatal("missing ADS-B version from Type 31 frames")
	}
	if aircraft.Latitude == nil || aircraft.Longitude == nil {
		t.Fatal("missing position from captured CPR frames")
	}
}

func TestDecodeAltitudeQBit(t *testing.T) {
	message := make([]byte, 14)
	message[0] = 0x8d
	message[1] = 0x45
	message[4] = 11 << 3
	encoded := encodeQAltitude(36000)
	message[5] = byte(encoded >> 4)
	message[6] = byte(encoded&0x0f) << 4

	decoded, ok := Decode(message)
	if !ok || decoded.Altitude == nil || *decoded.Altitude != 36000 {
		t.Fatalf("altitude = %v, ok=%v", decoded.Altitude, ok)
	}
}

func TestDecodeVelocityFields(t *testing.T) {
	message := make([]byte, 14)
	message[0] = 0x8d
	message[1] = 0x45
	message[4] = 19 << 3
	east := 101
	north := 51
	message[4] |= 1
	message[5] = byte(east >> 8)
	message[6] = byte(east)
	message[7] = 1<<7 | byte(north>>3)
	message[8] = byte(north&0x07) << 5
	vertical := 11
	message[9] = 11
	message[8] |= byte(vertical >> 6)
	message[9] |= byte(vertical&0x3f) << 2

	decoded, ok := Decode(message)
	if !ok {
		t.Fatal("expected message to decode")
	}
	wantSpeed := math.Hypot(100, 50) * 1.852
	if decoded.Speed == nil || math.Abs(*decoded.Speed-wantSpeed) > 0.001 {
		t.Fatalf("speed = %v, want %.3f", decoded.Speed, wantSpeed)
	}
	wantHeading := math.Atan2(100, -50) * 180 / math.Pi
	if wantHeading < 0 {
		wantHeading += 360
	}
	if decoded.Heading == nil || math.Abs(*decoded.Heading-wantHeading) > 0.001 {
		t.Fatalf("heading = %v, want %.3f", decoded.Heading, wantHeading)
	}
	if decoded.Vertical == nil || *decoded.Vertical != 640 {
		t.Fatalf("vertical rate = %v, want 640", decoded.Vertical)
	}
}

func TestDecodeCapturedVelocity(t *testing.T) {
	message, err := hex.DecodeString("8DC0618C99A07C17B07C84E8CBDE")
	if err != nil {
		t.Fatal(err)
	}
	decoded, ok := Decode(message)
	if !ok || decoded.Speed == nil || decoded.Heading == nil || decoded.Vertical == nil {
		t.Fatalf("velocity fields not decoded: %#v", decoded)
	}
	if math.Abs(*decoded.Speed-416.5) > 1 || math.Abs(*decoded.Heading-33.2) > 1 {
		t.Fatalf("velocity = %.1f km/h at %.1f degrees", *decoded.Speed, *decoded.Heading)
	}
}

func TestDecodeVerticalRateWithoutHorizontalVelocity(t *testing.T) {
	message := make([]byte, 14)
	message[0], message[1], message[4] = 0x8d, 0x45, 19<<3|1
	message[9] = 11 << 2
	decoded, ok := Decode(message)
	if !ok || decoded.Vertical == nil || *decoded.Vertical != 640 {
		t.Fatalf("vertical rate = %v, ok=%v; want 640", decoded.Vertical, ok)
	}
	if decoded.Speed != nil || decoded.Heading != nil {
		t.Fatalf("unavailable horizontal velocity decoded: %#v", decoded)
	}
}

func TestTrackerClearsReportedNavigationModes(t *testing.T) {
	tracker := NewTracker()
	for _, step := range []struct {
		frame string
		want  bool
	}{
		{"8DC0618CEB178888015F802FF1E4", true},
		{"8DC0618CEB178888015E0026FAA4", true},
		{"8DC0618CEB178888015F0028F724", false},
	} {
		message, err := hex.DecodeString(step.frame)
		if err != nil {
			t.Fatal(err)
		}
		tracker.Process(message, nil)
		aircraft, ok := tracker.Get("C0618C")
		if !ok || (len(aircraft.NavModes) > 0) != step.want {
			t.Fatalf("frame %s: aircraft=%+v, want modes=%v", step.frame, aircraft, step.want)
		}
	}
}

func TestDecodeCapturedType28Status(t *testing.T) {
	message, err := hex.DecodeString("8DC0618CE1000F00000000F3DE1D")
	if err != nil {
		t.Fatal(err)
	}
	decoded, ok := Decode(message)
	if !ok || decoded.Emergency != "no emergency" {
		t.Fatalf("emergency status = %q", decoded.Emergency)
	}
}

func TestDecodeCapturedType29TargetStatus(t *testing.T) {
	message, err := hex.DecodeString("8DC0618CEA178888015F88F3FB7F")
	if err != nil {
		t.Fatal(err)
	}
	decoded, ok := Decode(message)
	if !ok {
		t.Fatal("expected captured Type 29 to decode")
	}
	if decoded.TargetAltitudeSource != "" || decoded.SelectedAltitudeMCP != nil ||
		decoded.SelectedAltitudeFMS != nil {
		t.Fatalf("unexpected selected-altitude data from unavailable capture: %#v", decoded)
	}
}

func TestValidateModeSCRC(t *testing.T) {
	valid, err := hex.DecodeString("8D40058B58C901375147EFD09357")
	if err != nil {
		t.Fatal(err)
	}
	if !validModeSCRC(valid) {
		t.Fatal("known valid frame failed CRC")
	}
	valid[len(valid)-1] ^= 1
	if validModeSCRC(valid) {
		t.Fatal("corrupt frame passed CRC")
	}
}

func encodeEscapedBeast(payload []byte) []byte {
	body := []byte{0, 0, 0, 0, 0, 0x1a, 0}
	body = append(body, payload...)
	escaped := make([]byte, 0, len(body))
	for _, value := range body {
		escaped = append(escaped, value)
		if value == 0x1a {
			escaped = append(escaped, 0x1a)
		}
	}
	return escaped
}

func encodeQAltitude(feet int) int {
	encoded := (feet + 1000) / 25
	return (encoded & 0x0f) | 0x10 | (encoded&0x7f0)<<1
}
