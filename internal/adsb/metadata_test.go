package adsb

import "testing"

func setMEBits(message []byte, start, end, value int) {
	for bit := end; bit >= start; bit-- {
		byteIndex := 4 + bit/8
		bitIndex := 7 - (bit%8)
		if value&1 == 1 {
			message[byteIndex] |= 1 << bitIndex
		} else {
			message[byteIndex] &^= 1 << bitIndex
		}
		value >>= 1
	}
}

func TestDecodeType29Version2SelectedAltitude(t *testing.T) {
	message := make([]byte, 14)
	message[0] = 0x8d
	message[1] = 0x45
	message[2] = 0x48
	message[3] = 0x93
	message[4] = 29 << 3
	message[4] |= 1 // Type 29, subtype 1

	// 10,000 ft at 32-ft resolution, MCP/FCU source
	setMEBits(message, 10, 20, 10000/32+1)
	setMEBits(message, 21, 29, 266) // approximately 1012 hPa

	decoded, ok := Decode(message)
	if !ok {
		t.Fatal("expected Type 29 message to decode")
	}
	if decoded.SelectedAltitudeMCP == nil {
		t.Fatal("expected MCP selected altitude")
	}
	if got, want := *decoded.SelectedAltitudeMCP, 10000-(10000%32); got != want {
		t.Fatalf("MCP altitude = %d, want %d", got, want)
	}
	if decoded.QNH == nil {
		t.Fatal("expected QNH")
	}
}

func TestDecodeType29Version1SelectedAltitudeAndHeading(t *testing.T) {
	message := make([]byte, 14)
	message[0] = 0x8d
	message[1] = 0x45
	message[2] = 0x48
	message[3] = 0x93
	message[4] = 29 << 3

	setMEBits(message, 8, 9, 1) // MCP/FCU
	setMEBits(message, 16, 25, 100) // -1000 + 100 * 100 = 9000 ft
	setMEBits(message, 26, 27, 1)
	setMEBits(message, 28, 36, 128)

	decoded, ok := Decode(message)
	if !ok {
		t.Fatal("expected Type 29 message to decode")
	}
	if decoded.SelectedAltitudeMCP == nil || *decoded.SelectedAltitudeMCP != 9000 {
		t.Fatalf("MCP altitude = %v, want 9000", decoded.SelectedAltitudeMCP)
	}
	if decoded.SelectedHeading == nil {
		t.Fatal("expected selected heading")
	}
}
