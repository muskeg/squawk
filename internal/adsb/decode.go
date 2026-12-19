package adsb

import (
	"fmt"
	"math"
)

type Decoded struct {
	Hex                  string
	Callsign             string
	Category             int
	Squawk               string
	Emergency            string
	Altitude             *int
	GeometricAltitude    *int
	Speed                *float64
	Heading              *float64
	SelectedHeading      *float64
	Vertical             *int
	SelectedAltitudeMCP  *int
	SelectedAltitudeFMS  *int
	TargetAltitudeSource string
	QNH                  *float64
	NavModes             []string
	ADSBVersion          *int
	NACP                 *int
	NICBaro              *int
	SIL                  *int
	GVA                  *int
	SDA                  *int
	OnGround             bool
	OnGroundSet          bool
	CPREven              *float64
	CPREvenLat           *float64
	CPROdd               *float64
	CPROddLat            *float64
}

func Decode(message []byte) (Decoded, bool) {
	if len(message) < 7 {
		return Decoded{}, false
	}
	df := int(message[0] >> 3)
	if df != 17 && df != 18 {
		return Decoded{}, false
	}
	icao := int(message[1])<<16 | int(message[2])<<8 | int(message[3])
	if icao == 0 {
		return Decoded{}, false
	}
	decoded := Decoded{Hex: fmt.Sprintf("%06X", icao)}

	tc := int(message[4] >> 3)
	switch {
	case tc >= 1 && tc <= 4:
		decoded.Callsign = decodeCallsign(message)
		decoded.Category = tc<<3 | int(message[4]&0x07)
	case tc >= 5 && tc <= 8:
		decoded.OnGround = true
		decoded.OnGroundSet = true
		decodePosition(message, &decoded)
	case tc >= 9 && tc <= 18:
		decoded.OnGroundSet = true
		if altitude, ok := decodeAltitude(message); ok {
			decoded.Altitude = &altitude
		}
		decodePosition(message, &decoded)
	case tc >= 20 && tc <= 22:
		decoded.OnGroundSet = true
		if altitude, ok := decodeAltitude(message); ok {
			decoded.GeometricAltitude = &altitude
		}
		decodePosition(message, &decoded)
	case tc == 19:
		decodeVelocity(message, &decoded)
	case tc == 28:
		decodeAircraftStatus(message, &decoded)
	case tc == 29:
		decodeTargetStatus(message, &decoded)
	case tc == 31:
		decodeOperationalStatus(message, &decoded)
	}
	return decoded, true
}

func decodeCallsign(message []byte) string {
	const chars = "#ABCDEFGHIJKLMNOPQRSTUVWXYZ##### ###############0123456789######"
	value := make([]byte, 8)
	for i := 0; i < 8; i++ {
		index := 0
		for bit := 0; bit < 6; bit++ {
			sourceBit := 8 + i*6 + bit
			byteIndex := 4 + sourceBit/8
			bitIndex := 7 - (sourceBit % 8)
			if byteIndex >= len(message) {
				continue
			}
			index = index<<1 | int((message[byteIndex]>>bitIndex)&1)
		}
		if index >= len(chars) {
			index = 0
		}
		value[i] = chars[index]
	}
	return trimString(string(value))
}

func trimString(value string) string {
	out := []byte(value)
	for len(out) > 0 && (out[len(out)-1] == ' ' || out[len(out)-1] == '#') {
		out = out[:len(out)-1]
	}
	for len(out) > 0 && (out[0] == ' ' || out[0] == '#') {
		out = out[1:]
	}
	return string(out)
}

func decodeAltitude(message []byte) (int, bool) {
	raw := int(message[5])<<4 | int(message[6]>>4)
	if raw&0x10 == 0 {
		return 0, false
	}
	encoded := (raw & 0x0f) | ((raw >> 1) & 0x7f0)
	return encoded*25 - 1000, true
}

func decodePosition(message []byte, decoded *Decoded) {
	even, lat, lon, ok := decodeCPR(message)
	if !ok {
		return
	}
	if even {
		decoded.CPREven = &lon
		decoded.CPREvenLat = &lat
	} else {
		decoded.CPROdd = &lon
		decoded.CPROddLat = &lat
	}
}

func decodeCPR(message []byte) (even bool, lat, lon float64, ok bool) {
	latRaw := int(message[6]&0x03) << 15
	latRaw |= int(message[7]) << 7
	latRaw |= int(message[8] >> 1)
	lonRaw := int(message[8]&0x01) << 16
	lonRaw |= int(message[9]) << 8
	lonRaw |= int(message[10])
	cprOdd := ((message[6] >> 2) & 1) == 1
	lat = float64(latRaw)
	lon = float64(lonRaw)
	return !cprOdd, lat, lon, latRaw >= 0 && lonRaw >= 0
}

func decodeGlobal(evenLat, evenLon, oddLat, oddLon float64, evenIsNewer bool) (float64, float64, bool) {
	cprLatEven := evenLat / 131072.0
	cprLonEven := evenLon / 131072.0
	cprLatOdd := oddLat / 131072.0
	cprLonOdd := oddLon / 131072.0
	j := math.Floor(59*cprLatEven - 60*cprLatOdd + 0.5)

	rLatEven := (360.0 / 60.0) * (positiveMod(j, 60) + cprLatEven)
	rLatOdd := (360.0 / 59.0) * (positiveMod(j, 59) + cprLatOdd)
	if rLatEven >= 270 {
		rLatEven -= 360
	}
	if rLatOdd >= 270 {
		rLatOdd -= 360
	}
	if cprNL(rLatEven) != cprNL(rLatOdd) {
		return 0, 0, false
	}

	var lat, rLon float64
	if evenIsNewer {
		lat = rLatEven
		nl := cprNL(lat)
		ni := math.Max(nl, 1)
		m := math.Floor(cprLonEven*(nl-1) - cprLonOdd*nl + 0.5)
		rLon = (360.0 / ni) * (positiveMod(m, ni) + cprLonEven)
	} else {
		lat = rLatOdd
		nl := cprNL(lat)
		ni := math.Max(nl-1, 1)
		m := math.Floor(cprLonEven*(nl-1) - cprLonOdd*nl + 0.5)
		rLon = (360.0 / ni) * (positiveMod(m, ni) + cprLonOdd)
	}
	if rLon > 180 {
		rLon -= 360
	}
	if rLon < -180 {
		rLon += 360
	}
	return lat, rLon, lat >= -90 && lat <= 90
}

func decodeWithReference(cprFormat int, cprLat, cprLon float64, latRef, lonRef float64) (float64, float64, bool) {
	return decodeLocalCPR(cprFormat, cprLat, cprLon, latRef, lonRef, 360)
}

func decodeLocalCPR(cprFormat int, cprLat, cprLon float64, latRef, lonRef, span float64) (float64, float64, bool) {
	cprLat /= 131072.0
	cprLon /= 131072.0
	dLat := span / 59.0
	if cprFormat == 0 {
		dLat = span / 60.0
	}
	j := math.Floor(0.5 + latRef/dLat - cprLat)
	lat := dLat * (j + cprLat)
	ni := cprNL(lat) - float64(cprFormat)
	dLon := span
	if ni > 0 {
		dLon = span / ni
	}
	m := math.Floor(0.5 + lonRef/dLon - cprLon)
	lon := dLon * (m + cprLon)
	if lon > 180 {
		lon -= 360
	}
	if lon < -180 {
		lon += 360
	}
	return lat, lon, lat >= -90 && lat <= 90
}

func cprNL(lat float64) float64 {
	if lat < -87.0 {
		lat = -87.0
	}
	if lat > 87.0 {
		lat = 87.0
	}
	return math.Max(1, math.Floor(2*math.Pi/
		math.Acos(1-(1-math.Cos(math.Pi/30))*math.Pow(1/math.Cos(lat*math.Pi/180), 2))))
}

func positiveMod(value, divisor float64) float64 {
	result := math.Mod(value, divisor)
	if result < 0 {
		result += divisor
	}
	return result
}

func decodeVelocity(message []byte, decoded *Decoded) {
	subType := int(message[4] & 0x07)
	if subType == 1 || subType == 2 {
		ewSign := int(message[5]&0x04) >> 2
		ewRaw := int(message[5]&0x03)<<8 | int(message[6])
		nsSign := int(message[7] >> 7)
		nsRaw := int(message[7]&0x7f)<<3 | int(message[8]>>5)
		ewRate := ewRaw - 1
		nsRate := nsRaw - 1
		if ewRate >= 0 && nsRate >= 0 {
			if ewSign == 1 {
				ewRate = -ewRate
			}
			if nsSign == 1 {
				nsRate = -nsRate
			}
			speedKnots := math.Hypot(float64(ewRate), float64(nsRate))
			if subType == 2 {
				speedKnots *= 4
			}
			speedKnots *= 1.852
			heading := math.Atan2(float64(ewRate), float64(nsRate)) * 180 / math.Pi
			if heading < 0 {
				heading += 360
			}
			decoded.Speed = &speedKnots
			decoded.Heading = &heading
		}
	}
	verticalRaw := int(message[8]&0x07)<<6 | int(message[9]>>2)
	verticalAvailable := verticalRaw != 0
	if verticalAvailable {
		verticalSign := int(message[8]&0x08) >> 3
		rate := (verticalRaw - 1) * 64
		if verticalSign == 1 {
			rate = -rate
		}
		decoded.Vertical = &rate
	}
}

func validModeSCRC(message []byte) bool {
	const polynomial = 0xfff409
	remainder := 0
	for _, value := range message {
		for bit := 7; bit >= 0; bit-- {
			top := (remainder >> 23) & 1
			remainder = (remainder << 1) & 0xffffff
			if value&(1<<bit) != 0 {
				remainder |= 1
			}
			if top != 0 {
				remainder ^= polynomial
			}
		}
	}
	return remainder == 0
}

func decodeSquawk(message []byte) string {
	id := getMEBits(message, 11, 23)
	gillham := 0
	if id&0x1000 != 0 {
		gillham |= 0x0010
	}
	if id&0x0800 != 0 {
		gillham |= 0x1000
	}
	if id&0x0400 != 0 {
		gillham |= 0x0020
	}
	if id&0x0200 != 0 {
		gillham |= 0x2000
	}
	if id&0x0100 != 0 {
		gillham |= 0x0040
	}
	if id&0x0080 != 0 {
		gillham |= 0x4000
	}
	if id&0x0020 != 0 {
		gillham |= 0x0100
	}
	if id&0x0010 != 0 {
		gillham |= 0x0001
	}
	if id&0x0008 != 0 {
		gillham |= 0x0200
	}
	if id&0x0004 != 0 {
		gillham |= 0x0002
	}
	if id&0x0002 != 0 {
		gillham |= 0x0400
	}
	if id&0x0001 != 0 {
		gillham |= 0x0004
	}
	if gillham == 0 {
		return ""
	}
	a := (gillham >> 12) & 7
	b := (gillham >> 8) & 7
	c := (gillham >> 4) & 7
	d := gillham & 7
	return fmt.Sprintf("%01d%01d%01d%01d", a, b, c, d)
}

func getMEBits(message []byte, start, end int) int {
	if len(message) < 11 {
		return 0
	}
	value := 0
	for bit := start; bit <= end; bit++ {
		byteIndex := 4 + bit/8
		bitIndex := 7 - (bit % 8)
		if byteIndex >= len(message) {
			continue
		}
		value = value<<1 | int((message[byteIndex]>>bitIndex)&1)
	}
	return value
}

func decodeAircraftStatus(message []byte, decoded *Decoded) {
	subtype := getMEBits(message, 5, 7)
	if subtype == 1 {
		emergency := getMEBits(message, 8, 10)
		names := []string{"no emergency", "general emergency", "lifeguard", "minimum fuel",
			"no communications", "unlawful interference", "downed aircraft"}
		if emergency < len(names) {
			decoded.Emergency = names[emergency]
		}
		if squawk := decodeSquawk(message); squawk != "" {
			decoded.Squawk = squawk
		}
	}
}

func decodeTargetStatus(message []byte, decoded *Decoded) {
	subtype := getMEBits(message, 7, 7)
	switch subtype {
	case 0:
		source := getMEBits(message, 8, 9)
		switch source {
		case 1:
			decoded.TargetAltitudeSource = "MCP/FCU"
		case 2:
			decoded.TargetAltitudeSource = "aircraft"
		case 3:
			decoded.TargetAltitudeSource = "FMS"
		}

		if altitude := getMEBits(message, 16, 25); altitude != 0 {
			feet := -1000 + altitude*100
			switch source {
			case 1:
				decoded.SelectedAltitudeMCP = &feet
			case 3:
				decoded.SelectedAltitudeFMS = &feet
			}
		}

		verticalMode := getMEBits(message, 14, 15)
		if verticalMode == 1 && source == 3 {
			decoded.NavModes = append(decoded.NavModes, "vnav")
		} else if verticalMode == 1 {
			decoded.NavModes = append(decoded.NavModes, "autopilot")
		} else if verticalMode == 2 && source == 2 {
			decoded.NavModes = append(decoded.NavModes, "altitude hold")
		} else if verticalMode == 2 && source == 3 {
			decoded.NavModes = append(decoded.NavModes, "vnav")
		} else if verticalMode == 2 {
			decoded.NavModes = append(decoded.NavModes, "autopilot")
		}

		horizontalSource := getMEBits(message, 26, 27)
		if horizontalSource != 0 {
			rawHeading := getMEBits(message, 28, 36)
			heading := float64(rawHeading) * 360.0 / 512.0
			decoded.SelectedHeading = &heading
			horizontalMode := getMEBits(message, 38, 39)
			if horizontalMode == 1 || horizontalMode == 2 {
				if horizontalSource == 3 {
					decoded.NavModes = append(decoded.NavModes, "lnav")
				} else {
					decoded.NavModes = append(decoded.NavModes, "autopilot")
				}
			}
		}

		nacp := getMEBits(message, 40, 43)
		nicBaro := getMEBits(message, 44, 44)
		sil := getMEBits(message, 45, 46)
		decoded.NACP = &nacp
		decoded.NICBaro = &nicBaro
		decoded.SIL = &sil
	case 1:
		isFMS := getMEBits(message, 9, 9) == 1
		altitudeBits := getMEBits(message, 10, 20)
		if altitudeBits != 0 {
			feet := (altitudeBits - 1) * 32
			if isFMS {
				decoded.SelectedAltitudeFMS = &feet
				decoded.TargetAltitudeSource = "FMS"
			} else {
				decoded.SelectedAltitudeMCP = &feet
				decoded.TargetAltitudeSource = "MCP/FCU"
			}
		}

		baroBits := getMEBits(message, 21, 29)
		if baroBits != 0 {
			qnh := 800.0 + float64(baroBits-1)*0.8
			decoded.QNH = &qnh
		}
		if getMEBits(message, 30, 30) == 1 {
			heading := float64(getMEBits(message, 31, 39)) * 180.0 / 256.0
			decoded.SelectedHeading = &heading
		}
		nacp := getMEBits(message, 40, 43)
		nicBaro := getMEBits(message, 44, 44)
		sil := getMEBits(message, 45, 46)
		decoded.NACP = &nacp
		decoded.NICBaro = &nicBaro
		decoded.SIL = &sil
		if getMEBits(message, 47, 47) == 1 {
			decoded.NavModes = []string{}
			modeBits := getMEBits(message, 48, 54)
			if modeBits&(1<<6) != 0 {
				decoded.NavModes = append(decoded.NavModes, "autopilot")
			}
			if modeBits&(1<<5) != 0 {
				decoded.NavModes = append(decoded.NavModes, "vnav")
			}
			if modeBits&(1<<4) != 0 {
				decoded.NavModes = append(decoded.NavModes, "altitude hold")
			}
			if modeBits&(1<<2) != 0 {
				decoded.NavModes = append(decoded.NavModes, "approach")
			}
			if modeBits&(1<<1) != 0 {
				decoded.NavModes = append(decoded.NavModes, "tcas")
			}
			if modeBits&(1<<0) != 0 {
				decoded.NavModes = append(decoded.NavModes, "lnav")
			}
		}
	}
}

func decodeOperationalStatus(message []byte, decoded *Decoded) {
	subtype := getMEBits(message, 5, 7)
	if subtype != 0 && subtype != 1 {
		return
	}
	version := getMEBits(message, 41, 43)
	decoded.ADSBVersion = &version
	nacp := getMEBits(message, 45, 48)
	if nacp != 0 {
		decoded.NACP = &nacp
	}
	sil := getMEBits(message, 51, 52)
	decoded.SIL = &sil
	if subtype == 0 {
		nicBaro := getMEBits(message, 44, 44)
		decoded.NICBaro = &nicBaro
	}
	if version == 2 {
		gva := getMEBits(message, 49, 50)
		decoded.GVA = &gva
		nicBaro := getMEBits(message, 53, 53)
		decoded.NICBaro = &nicBaro
		if subtype == 0 {
			sda := getMEBits(message, 31, 32)
			if sda != 0 {
				decoded.SDA = &sda
			}
		}
	}
}
