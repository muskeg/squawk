package adsb

import (
	"context"
	"encoding/hex"
	"log"
	"math"
	"sync"
	"time"

	"github.com/muskeg/squawk/internal/store"
)

const coverageSectors = 36
const (
	reanchorAfter       = 3
	maxGroundSpeedKmh   = 100.0
	minAirSpeedBoundKmh = 300.0
	speedMargin         = 1.5
	positionToleranceKm = 1.0
)

type Aircraft struct {
	Hex                  string    `json:"hex"`
	Callsign             string    `json:"callsign,omitempty"`
	Category             int       `json:"category,omitempty"`
	Squawk               string    `json:"squawk,omitempty"`
	Latitude             *float64  `json:"latitude,omitempty"`
	Longitude            *float64  `json:"longitude,omitempty"`
	Altitude             *int      `json:"altitude,omitempty"`
	Speed                *float64  `json:"speed,omitempty"`
	Heading              *float64  `json:"heading,omitempty"`
	Vertical             *int      `json:"vertical_rate,omitempty"`
	GeometricAltitude    *int      `json:"geometric_altitude,omitempty"`
	SelectedAltitudeMCP  *int      `json:"selected_altitude_mcp,omitempty"`
	SelectedAltitudeFMS  *int      `json:"selected_altitude_fms,omitempty"`
	SelectedHeading      *float64  `json:"selected_heading,omitempty"`
	TargetAltitudeSource string    `json:"target_altitude_source,omitempty"`
	QNH                  *float64  `json:"qnh_hpa,omitempty"`
	NavModes             []string  `json:"nav_modes,omitempty"`
	Emergency            string    `json:"emergency,omitempty"`
	ADSBVersion          *int      `json:"adsb_version,omitempty"`
	NACP                 *int      `json:"nacp,omitempty"`
	NICBaro              *int      `json:"nic_baro,omitempty"`
	SIL                  *int      `json:"sil,omitempty"`
	GVA                  *int      `json:"gva,omitempty"`
	SDA                  *int      `json:"sda,omitempty"`
	OnGround             bool      `json:"on_ground"`
	SeenAt               time.Time `json:"seen_at"`
	Messages             int       `json:"messages"`
	PositionSeenAt       time.Time `json:"position_seen_at,omitempty"`
	PositionSource       string    `json:"position_source,omitempty"`
	RSSI                 *float64  `json:"rssi,omitempty"`
	HasGlobalPosition    bool      `json:"-"`
	LastStoredAt         time.Time `json:"-"`
	EvenCPRLat           *float64  `json:"-"`
	EvenCPRLon           *float64  `json:"-"`
	OddCPRLat            *float64  `json:"-"`
	OddCPRLon            *float64  `json:"-"`
	EvenCPRAt            time.Time `json:"-"`
	OddCPRAt             time.Time `json:"-"`
	LastPositionAt       time.Time `json:"-"`
	RejectedLat          float64   `json:"-"`
	RejectedLon          float64   `json:"-"`
	RejectedCount        int       `json:"-"`
}

type Tracker struct {
	mu              sync.RWMutex
	aircraft        map[string]*Aircraft
	receiverLat     float64
	receiverLon     float64
	hasReference    bool
	feedConnected   bool
	lastFeedFrameAt time.Time
	feedFrames      uint64
	modeSFrames     uint64
	maxDistanceKm   float64
	coverage        [coverageSectors]CoverageSector
}

type Reference struct {
	Latitude  float64
	Longitude float64
}

type FeedStatus struct {
	Connected   bool      `json:"connected"`
	Healthy     bool      `json:"healthy"`
	LastFrameAt time.Time `json:"last_frame_at,omitempty"`
	Frames      uint64    `json:"frames"`
	ModeSFrames uint64    `json:"mode_s_frames"`
}

type CoverageSector struct {
	BearingDegrees float64 `json:"bearing_degrees"`
	DistanceKm     float64 `json:"distance_km"`
	RSSI           float64 `json:"rssi"`
	Samples        uint64  `json:"samples"`
}

type ReceiverStats struct {
	Feed             FeedStatus       `json:"feed"`
	MaxDistanceKm    float64          `json:"max_distance_km"`
	Coverage         []CoverageSector `json:"coverage"`
	PositionedTracks int              `json:"positioned_tracks"`
	Tracks           int              `json:"tracks"`
}

func NewTracker(references ...Reference) *Tracker {
	tracker := &Tracker{aircraft: make(map[string]*Aircraft)}
	if len(references) > 0 {
		tracker.receiverLat = references[0].Latitude
		tracker.receiverLon = references[0].Longitude
		tracker.hasReference = true
	}
	return tracker
}

func haversineKm(lat1, lon1, lat2, lon2 float64) float64 {
	const earthRadiusKm = 6371.0
	toRad := func(value float64) float64 { return value * 3.141592653589793 / 180.0 }
	dLat := toRad(lat2 - lat1)
	dLon := toRad(lon2 - lon1)
	a := math.Sin(dLat/2)*math.Sin(dLat/2) +
		math.Cos(toRad(lat1))*math.Cos(toRad(lat2))*math.Sin(dLon/2)*math.Sin(dLon/2)
	a = math.Max(0, math.Min(1, a))
	return earthRadiusKm * 2 * math.Atan2(math.Sqrt(a), math.Sqrt(1-a))
}

func (t *Tracker) Snapshot() []Aircraft {
	t.mu.RLock()
	defer t.mu.RUnlock()
	out := make([]Aircraft, 0, len(t.aircraft))
	for _, aircraft := range t.aircraft {
		copy := *aircraft
		out = append(out, copy)
	}
	return out
}

func (t *Tracker) Get(hexCode string) (*Aircraft, bool) {
	t.mu.RLock()
	defer t.mu.RUnlock()
	aircraft, ok := t.aircraft[hexCode]
	if !ok {
		return nil, false
	}
	copy := *aircraft
	return &copy, true
}

func (t *Tracker) SetFeedConnected(connected bool) {
	t.mu.Lock()
	t.feedConnected = connected
	t.mu.Unlock()
}

func (t *Tracker) NoteFeedFrame() {
	t.mu.Lock()
	t.lastFeedFrameAt = time.Now().UTC()
	t.feedFrames++
	t.mu.Unlock()
}

func (t *Tracker) FeedStatus() FeedStatus {
	t.mu.RLock()
	defer t.mu.RUnlock()
	return FeedStatus{
		Connected: t.feedConnected,
		Healthy: t.feedConnected && !t.lastFeedFrameAt.IsZero() &&
			time.Since(t.lastFeedFrameAt) <= 30*time.Second,
		LastFrameAt: t.lastFeedFrameAt,
		Frames:      t.feedFrames,
		ModeSFrames: t.modeSFrames,
	}
}

func (t *Tracker) ReceiverStats() ReceiverStats {
	t.mu.RLock()
	defer t.mu.RUnlock()
	coverage := make([]CoverageSector, 0, coverageSectors)
	positioned := 0
	for _, aircraft := range t.aircraft {
		if aircraft.Latitude != nil && aircraft.Longitude != nil {
			positioned++
		}
	}
	for _, sector := range t.coverage {
		if sector.Samples > 0 {
			coverage = append(coverage, sector)
		}
	}
	return ReceiverStats{
		Feed: FeedStatus{
			Connected: t.feedConnected,
			Healthy: t.feedConnected && !t.lastFeedFrameAt.IsZero() &&
				time.Since(t.lastFeedFrameAt) <= 30*time.Second,
			LastFrameAt: t.lastFeedFrameAt,
			Frames:      t.feedFrames,
			ModeSFrames: t.modeSFrames,
		},
		MaxDistanceKm:    t.maxDistanceKm,
		Coverage:         coverage,
		PositionedTracks: positioned,
		Tracks:           len(t.aircraft),
	}
}

func (t *Tracker) Prune(ctx context.Context, staleAfter time.Duration) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			now := time.Now().UTC()
			t.mu.Lock()
			for hexCode, aircraft := range t.aircraft {
				if now.Sub(aircraft.SeenAt) > staleAfter {
					delete(t.aircraft, hexCode)
				}
			}
			t.mu.Unlock()
		}
	}
}

func (t *Tracker) Process(msg []byte, st *store.Store) {
	t.ProcessWithSignal(msg, 0, false, st)
}

func (t *Tracker) ProcessWithSignal(msg []byte, rawSignal byte, hasSignal bool, st *store.Store) {
	if len(msg) != 14 || !validModeSCRC(msg) {
		return
	}
	decoded, ok := Decode(msg)
	if !ok {
		return
	}
	now := time.Now().UTC()

	t.mu.Lock()
	t.modeSFrames++
	aircraft := t.aircraft[decoded.Hex]
	if aircraft == nil {
		aircraft = &Aircraft{Hex: decoded.Hex}
		t.aircraft[decoded.Hex] = aircraft
	}
	aircraft.SeenAt = now
	aircraft.Messages++
	if hasSignal {
		rssi := beastRSSI(rawSignal)
		aircraft.RSSI = &rssi
	}
	if decoded.Callsign != "" {
		aircraft.Callsign = decoded.Callsign
	}
	if decoded.Category != 0 {
		aircraft.Category = decoded.Category
	}
	if decoded.Squawk != "" {
		aircraft.Squawk = decoded.Squawk
	}
	if decoded.Altitude != nil {
		aircraft.Altitude = decoded.Altitude
	}
	if decoded.GeometricAltitude != nil {
		aircraft.GeometricAltitude = decoded.GeometricAltitude
	}
	if decoded.Speed != nil {
		aircraft.Speed = decoded.Speed
	}
	if decoded.Heading != nil {
		aircraft.Heading = decoded.Heading
	}
	if decoded.Vertical != nil {
		aircraft.Vertical = decoded.Vertical
	}
	if decoded.SelectedAltitudeMCP != nil {
		aircraft.SelectedAltitudeMCP = decoded.SelectedAltitudeMCP
	}
	if decoded.SelectedAltitudeFMS != nil {
		aircraft.SelectedAltitudeFMS = decoded.SelectedAltitudeFMS
	}
	if decoded.SelectedHeading != nil {
		aircraft.SelectedHeading = decoded.SelectedHeading
	}
	if decoded.TargetAltitudeSource != "" {
		aircraft.TargetAltitudeSource = decoded.TargetAltitudeSource
	}
	if decoded.QNH != nil {
		aircraft.QNH = decoded.QNH
	}
	if len(decoded.NavModes) > 0 {
		aircraft.NavModes = decoded.NavModes
	}
	if decoded.Emergency != "" {
		aircraft.Emergency = decoded.Emergency
	}
	if decoded.ADSBVersion != nil {
		aircraft.ADSBVersion = decoded.ADSBVersion
	}
	if decoded.NACP != nil {
		aircraft.NACP = decoded.NACP
	}
	if decoded.NICBaro != nil {
		aircraft.NICBaro = decoded.NICBaro
	}
	if decoded.SIL != nil {
		aircraft.SIL = decoded.SIL
	}
	if decoded.GVA != nil {
		aircraft.GVA = decoded.GVA
	}
	if decoded.SDA != nil {
		aircraft.SDA = decoded.SDA
	}
	if decoded.OnGroundSet {
		aircraft.OnGround = decoded.OnGround
	}

	lat, lon, source := t.decodePosition(aircraft, decoded, now)
	if source != "" {
		aircraft.Latitude = &lat
		aircraft.Longitude = &lon
		aircraft.PositionSeenAt = now
		aircraft.PositionSource = source
		aircraft.LastPositionAt = now
		aircraft.HasGlobalPosition = aircraft.HasGlobalPosition || source == "global"
		t.noteCoverage(aircraft, lat, lon)
	}
	shouldStore := aircraft.LastStoredAt.IsZero() || now.Sub(aircraft.LastStoredAt) >= time.Second
	if shouldStore {
		aircraft.LastStoredAt = now
	}
	snapshot := *aircraft
	t.mu.Unlock()

	raw := hex.EncodeToString(msg)
	if st != nil && shouldStore {
		if err := st.QueueObservation(store.Observation{
			Hex: snapshot.Hex, Callsign: snapshot.Callsign, Category: snapshot.Category,
			Squawk: snapshot.Squawk, Latitude: snapshot.Latitude, Longitude: snapshot.Longitude,
			Altitude: snapshot.Altitude, GeometricAltitude: snapshot.GeometricAltitude,
			Speed: snapshot.Speed, Heading: snapshot.Heading, VerticalRate: snapshot.Vertical,
			SelectedAltitudeMCP:  snapshot.SelectedAltitudeMCP,
			SelectedAltitudeFMS:  snapshot.SelectedAltitudeFMS,
			SelectedHeading:      snapshot.SelectedHeading,
			TargetAltitudeSource: snapshot.TargetAltitudeSource,
			QNH:                  snapshot.QNH,
			NavModes:             snapshot.NavModes,
			Emergency:            snapshot.Emergency,
			ADSBVersion:          snapshot.ADSBVersion,
			NACP:                 snapshot.NACP,
			NICBaro:              snapshot.NICBaro,
			SIL:                  snapshot.SIL,
			GVA:                  snapshot.GVA,
			SDA:                  snapshot.SDA,
			PositionSource:       snapshot.PositionSource,
			RSSI:                 snapshot.RSSI,
			OnGround:             snapshot.OnGround,
			SeenAt:               now,
			RawHex:               raw,
		}); err != nil {
			log.Printf("persist observation for %s: %v", snapshot.Hex, err)
		}
	}
}

func beastRSSI(raw byte) float64 {
	if raw == 0 {
		return -99
	}
	return 10 * math.Log10(float64(raw)/255)
}

func (t *Tracker) noteCoverage(aircraft *Aircraft, latitude, longitude float64) {
	if !t.hasReference || !aircraft.HasGlobalPosition {
		return
	}
	distance := haversineKm(t.receiverLat, t.receiverLon, latitude, longitude)
	if distance > t.maxDistanceKm {
		t.maxDistanceKm = distance
	}
	if aircraft.RSSI == nil {
		return
	}
	latitude1 := t.receiverLat * math.Pi / 180
	latitude2 := latitude * math.Pi / 180
	deltaLongitude := (longitude - t.receiverLon) * math.Pi / 180
	y := math.Sin(deltaLongitude) * math.Cos(latitude2)
	x := math.Cos(latitude1)*math.Sin(latitude2) -
		math.Sin(latitude1)*math.Cos(latitude2)*math.Cos(deltaLongitude)
	bearing := math.Mod(math.Atan2(y, x)*180/math.Pi+360, 360)
	index := int(math.Round(bearing/(360/coverageSectors))) % coverageSectors
	sector := &t.coverage[index]
	sector.BearingDegrees = float64(index) * 360 / coverageSectors
	sector.Samples++
	sector.RSSI = sector.RSSI + (*aircraft.RSSI-sector.RSSI)/float64(sector.Samples)
	if distance > sector.DistanceKm {
		sector.DistanceKm = distance
	}
}

func (t *Tracker) decodePosition(aircraft *Aircraft, decoded Decoded, now time.Time) (float64, float64, string) {
	if decoded.CPREven != nil && decoded.CPREvenLat != nil {
		aircraft.EvenCPRLat = decoded.CPREvenLat
		aircraft.EvenCPRLon = decoded.CPREven
		aircraft.EvenCPRAt = now
	}
	if decoded.CPROdd != nil && decoded.CPROddLat != nil {
		aircraft.OddCPRLat = decoded.CPROddLat
		aircraft.OddCPRLon = decoded.CPROdd
		aircraft.OddCPRAt = now
	}
	pairGap := aircraft.EvenCPRAt.Sub(aircraft.OddCPRAt)
	if pairGap < 0 {
		pairGap = -pairGap
	}
	var localLat, localLon float64
	localOK := false
	format := -1
	var cprLat, cprLon float64
	switch {
	case decoded.CPREven != nil:
		format = 0
		cprLat, cprLon = *decoded.CPREvenLat, *decoded.CPREven
	case decoded.CPROdd != nil:
		format = 1
		cprLat, cprLon = *decoded.CPROddLat, *decoded.CPROdd
	}
	if format >= 0 {
		refLat, refLon := t.receiverLat, t.receiverLon
		hasReference := t.hasReference
		if aircraft.Latitude != nil && aircraft.Longitude != nil {
			refLat, refLon = *aircraft.Latitude, *aircraft.Longitude
			hasReference = true
		}
		if hasReference {
			localLat, localLon, localOK = decodeWithReference(format, cprLat, cprLon, refLat, refLon)
			localOK = localOK && t.positionPlausible(aircraft, localLat, localLon, now)
		}
	}

	var globalLat, globalLon float64
	globalOK := false
	if format >= 0 && aircraft.EvenCPRLat != nil && aircraft.OddCPRLat != nil &&
		pairGap <= 10*time.Second &&
		now.Sub(aircraft.EvenCPRAt) <= 10*time.Second &&
		now.Sub(aircraft.OddCPRAt) <= 10*time.Second {
		evenIsNewer := aircraft.EvenCPRAt.After(aircraft.OddCPRAt)
		globalLat, globalLon, globalOK = decodeGlobal(*aircraft.EvenCPRLat, *aircraft.EvenCPRLon,
			*aircraft.OddCPRLat, *aircraft.OddCPRLon, evenIsNewer)
		if globalOK && !t.positionPlausible(aircraft, globalLat, globalLon, now) {
			// A first bad fix would otherwise reject every correct position until
			// the speed window opens. Re-anchor on repeated consistent global fixes.
			if aircraft.RejectedCount > 0 && haversineKm(aircraft.RejectedLat, aircraft.RejectedLon, globalLat, globalLon) <= 5 {
				aircraft.RejectedCount++
			} else {
				aircraft.RejectedCount = 1
			}
			aircraft.RejectedLat, aircraft.RejectedLon = globalLat, globalLon
			if aircraft.RejectedCount >= reanchorAfter {
				aircraft.Latitude, aircraft.Longitude = nil, nil
				aircraft.RejectedCount = 0
			} else {
				globalOK = false
			}
		} else if globalOK {
			aircraft.RejectedCount = 0
		}
	}

	if globalOK && (!localOK || haversineKm(globalLat, globalLon, localLat, localLon) <= 5) {
		return globalLat, globalLon, "global"
	}
	if localOK {
		return localLat, localLon, "local"
	}
	return 0, 0, ""
}

func (t *Tracker) positionPlausible(aircraft *Aircraft, latitude, longitude float64, now time.Time) bool {
	if latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180 {
		return false
	}
	if aircraft.Latitude == nil || aircraft.Longitude == nil || aircraft.LastPositionAt.IsZero() {
		return true
	}
	elapsed := now.Sub(aircraft.LastPositionAt)
	distance := haversineKm(*aircraft.Latitude, *aircraft.Longitude, latitude, longitude)
	if elapsed <= 0 {
		return distance == 0
	}
	return distance <= maxPositionSpeed(aircraft)*elapsed.Hours()+positionToleranceKm
}

// maxPositionSpeed bounds plausible movement using the aircraft's own reported
// ground speed (km/h) when known, falling back to the global limit.
func maxPositionSpeed(aircraft *Aircraft) float64 {
	if aircraft.OnGround {
		return maxGroundSpeedKmh
	}
	if aircraft.Speed == nil || *aircraft.Speed <= 0 {
		return store.MaxPositionSpeedKmh
	}
	return math.Min(store.MaxPositionSpeedKmh, math.Max(minAirSpeedBoundKmh, *aircraft.Speed*speedMargin))
}

func (t *Tracker) TrackCount() int {
	t.mu.RLock()
	defer t.mu.RUnlock()
	return len(t.aircraft)
}

func (t *Tracker) PositionedCount() int {
	t.mu.RLock()
	defer t.mu.RUnlock()
	count := 0
	for _, aircraft := range t.aircraft {
		if aircraft.Latitude != nil && aircraft.Longitude != nil {
			count++
		}
	}
	return count
}
