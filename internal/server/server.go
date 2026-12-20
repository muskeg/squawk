package server

import (
	"encoding/json"
	"fmt"
	"image"
	"log"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/muskeg/squawk/internal/adsb"
	"github.com/muskeg/squawk/internal/adsbdb"
	"github.com/muskeg/squawk/internal/store"
)

type Config struct {
	BeastHost        string
	BeastPort        string
	ReceiverLat      float64
	ReceiverLon      float64
	MaxRangeKm       float64
	MaxDatabaseBytes int64
	StaleAfter       time.Duration
	ADSBDB           *adsbdb.Service
	TinyPNGMapPath   string
}

type Server struct {
	tracker *adsb.Tracker
	store   *store.Store
	config  Config

	tinyPNGMapOnce sync.Once
	tinyPNGMap     image.Image

	rangeMu         sync.Mutex
	rangeKm         float64
	rangeMeasuredAt time.Time
}

const storedRangeTTL = 5 * time.Minute

func (s *Server) storedMaxDistance() (float64, error) {
	s.rangeMu.Lock()
	defer s.rangeMu.Unlock()
	if !s.rangeMeasuredAt.IsZero() && time.Since(s.rangeMeasuredAt) < storedRangeTTL {
		return s.rangeKm, nil
	}
	value, err := s.store.MaxDistanceFrom(s.config.ReceiverLat, s.config.ReceiverLon)
	if err != nil {
		return s.rangeKm, err
	}
	s.rangeKm, s.rangeMeasuredAt = value, time.Now()
	return value, nil
}

func New(tracker *adsb.Tracker, st *store.Store, config Config) http.Handler {
	s := &Server{tracker: tracker, store: st, config: config}
	mux := http.NewServeMux()
	mux.HandleFunc("/health", s.health)
	mux.HandleFunc("/api/config", s.configHandler)
	mux.HandleFunc("/api/aircraft", s.aircraft)
	mux.HandleFunc("/api/aircraft/", s.history)
	mux.HandleFunc("/api/tracks", s.tracks)
	mux.HandleFunc("/api/metadata/aircraft/", s.aircraftMetadata)
	mux.HandleFunc("/api/metadata/callsign/", s.callsignMetadata)
	mux.HandleFunc("/api/events", s.events)
	mux.HandleFunc("/api/storage", s.storage)
	mux.HandleFunc("/api/receiver", s.receiver)
	mux.HandleFunc("/tiny", s.tinyPNGDisplay)
	mux.HandleFunc("/display/tiny", s.tinyPNGDisplay)
	return withCORS(mux)
}

func (s *Server) receiver(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	stats := s.tracker.ReceiverStats()
	maxDistanceKm := stats.MaxDistanceKm
	storedMaxDistanceKm, err := s.storedMaxDistance()
	if err != nil {
		log.Printf("measure stored receiver range: %v", err)
	} else if storedMaxDistanceKm > maxDistanceKm {
		maxDistanceKm = storedMaxDistanceKm
	}
	writeJSON(w, map[string]any{
		"latitude":          s.config.ReceiverLat,
		"longitude":         s.config.ReceiverLon,
		"host":              s.config.BeastHost,
		"port":              s.config.BeastPort,
		"max_range_km":      s.config.MaxRangeKm,
		"max_distance_km":   maxDistanceKm,
		"messages":          stats.Feed.ModeSFrames,
		"frames":            stats.Feed.Frames,
		"feed":              stats.Feed,
		"coverage":          stats.Coverage,
		"positioned_tracks": stats.PositionedTracks,
		"tracks":            stats.Tracks,
	})
}

func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, map[string]any{"status": "ok", "feed": s.tracker.FeedStatus()})
}

func (s *Server) configHandler(w http.ResponseWriter, r *http.Request) {
	metadataSources := []string{"ads-b"}
	if s.config.ADSBDB != nil {
		metadataSources = append(metadataSources, "adsbdb")
	}
	writeJSON(w, map[string]any{
		"beast_host":                    s.config.BeastHost,
		"beast_port":                    s.config.BeastPort,
		"receiver_lat":                  s.config.ReceiverLat,
		"receiver_lon":                  s.config.ReceiverLon,
		"max_range_km":                  s.config.MaxRangeKm,
		"max_database_bytes":            s.config.MaxDatabaseBytes,
		"stale_after_seconds":           s.config.StaleAfter.Seconds(),
		"metadata_sources":              metadataSources,
		"selected_navigation_available": true,
		"autopilot_available":           true,
		"autopilot_note":                "ADS-B exposes selected MCP/FMS altitude, heading, QNH, and engaged navigation mode indicators when transmitted; it does not expose full cockpit or flight-management configuration.",
	})
}

func (s *Server) aircraftMetadata(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if s.config.ADSBDB == nil {
		http.Error(w, "aircraft metadata provider unavailable", http.StatusServiceUnavailable)
		return
	}
	hexCode := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/metadata/aircraft/"), "/")
	if strings.Contains(hexCode, "/") || hexCode == "" {
		http.NotFound(w, r)
		return
	}
	result, err := s.config.ADSBDB.Lookup(r.Context(), hexCode)
	if err != nil {
		if strings.Contains(err.Error(), "invalid ICAO hex") {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		log.Printf("lookup aircraft metadata for %s: %v", hexCode, err)
		http.Error(w, "aircraft metadata unavailable", http.StatusBadGateway)
		return
	}
	writeJSON(w, result)
}

func (s *Server) callsignMetadata(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if s.config.ADSBDB == nil {
		http.Error(w, "flight metadata provider unavailable", http.StatusServiceUnavailable)
		return
	}
	callsign := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/metadata/callsign/"), "/")
	if strings.Contains(callsign, "/") || callsign == "" {
		http.NotFound(w, r)
		return
	}
	result, err := s.config.ADSBDB.LookupRoute(r.Context(), callsign)
	if err != nil {
		if strings.Contains(err.Error(), "invalid callsign") {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		log.Printf("lookup flight route for %s: %v", callsign, err)
		http.Error(w, "flight route unavailable", http.StatusBadGateway)
		return
	}
	writeJSON(w, result)
}

func (s *Server) aircraft(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	at := time.Now().UTC()
	historical := false
	if value := r.URL.Query().Get("at"); value != "" {
		parsed, err := time.Parse(time.RFC3339, value)
		if err != nil {
			http.Error(w, "invalid at timestamp", http.StatusBadRequest)
			return
		}
		at = parsed.UTC()
		historical = true
	}
	if historical {
		aircraft, err := s.store.At(at, s.config.StaleAfter)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(w, map[string]any{"now": at, "historical": true, "aircraft": aircraft})
		return
	}
	writeJSON(w, map[string]any{
		"now": at, "historical": false, "aircraft": s.tracker.Snapshot(),
		"feed": s.tracker.FeedStatus(),
	})
}

func (s *Server) history(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	hexCode := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/aircraft/"), "/")
	if strings.Contains(hexCode, "/") || hexCode == "" {
		http.NotFound(w, r)
		return
	}
	hexCode = strings.ToUpper(hexCode)
	to := time.Now().UTC()
	from := to.Add(-24 * time.Hour)
	if value := r.URL.Query().Get("from"); value != "" {
		parsed, err := time.Parse(time.RFC3339, value)
		if err != nil {
			http.Error(w, "invalid from timestamp", http.StatusBadRequest)
			return
		}
		from = parsed.UTC()
	}
	if value := r.URL.Query().Get("to"); value != "" {
		parsed, err := time.Parse(time.RFC3339, value)
		if err != nil {
			http.Error(w, "invalid to timestamp", http.StatusBadRequest)
			return
		}
		to = parsed.UTC()
	}
	if from.After(to) {
		http.Error(w, "from must be before to", http.StatusBadRequest)
		return
	}
	limit, err := parseOptionalInt(r.URL.Query().Get("limit"), 1000, 100, 10000)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	points, err := s.store.History(hexCode, from, to, limit)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, map[string]any{"hex": hexCode, "from": from, "to": to, "points": points})
}

func (s *Server) tracks(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	allAircraft := r.URL.Query().Get("all") == "true"
	hexValues := strings.Split(r.URL.Query().Get("hex"), ",")
	hexCodes := make([]string, 0, len(hexValues))
	seen := make(map[string]struct{}, len(hexValues))
	for _, value := range hexValues {
		hexCode := strings.ToUpper(strings.TrimSpace(value))
		if hexCode == "" || strings.Contains(hexCode, "/") {
			continue
		}
		if _, ok := seen[hexCode]; ok {
			continue
		}
		seen[hexCode] = struct{}{}
		hexCodes = append(hexCodes, hexCode)
	}
	if len(hexCodes) == 0 && !allAircraft {
		http.Error(w, "hex is required", http.StatusBadRequest)
		return
	}
	if len(hexCodes) > 500 {
		http.Error(w, "too many hex values", http.StatusBadRequest)
		return
	}

	to := time.Now().UTC()
	from := to.Add(-24 * time.Hour)
	if value := r.URL.Query().Get("from"); value != "" {
		parsed, err := time.Parse(time.RFC3339, value)
		if err != nil {
			http.Error(w, "invalid from timestamp", http.StatusBadRequest)
			return
		}
		from = parsed.UTC()
	}
	if value := r.URL.Query().Get("to"); value != "" {
		parsed, err := time.Parse(time.RFC3339, value)
		if err != nil {
			http.Error(w, "invalid to timestamp", http.StatusBadRequest)
			return
		}
		to = parsed.UTC()
	}
	if from.After(to) {
		http.Error(w, "from must be before to", http.StatusBadRequest)
		return
	}
	limit, err := parseOptionalInt(r.URL.Query().Get("limit"), 1000, 100, 10000)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	tracks, err := s.store.Histories(hexCodes, from, to, limit)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, map[string]any{"tracks": tracks, "from": from, "to": to})
}

func (s *Server) events(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")

	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-ticker.C:
			payload, _ := json.Marshal(map[string]any{
				"now": time.Now().UTC(), "aircraft": s.tracker.Snapshot(),
				"feed": s.tracker.FeedStatus(),
			})
			_, _ = w.Write([]byte("data: "))
			_, _ = w.Write(payload)
			_, _ = w.Write([]byte("\n\n"))
			flusher.Flush()
		}
	}
}

func (s *Server) storage(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	estimateHours := s.configHoursEstimate()
	if value := r.URL.Query().Get("hours"); value != "" {
		hours, err := strconv.ParseFloat(value, 64)
		if err != nil || hours <= 0 || hours > 24*365*10 {
			http.Error(w, "hours must be a positive number no greater than 10 years", http.StatusBadRequest)
			return
		}
		estimateHours = hours
	}
	stats, err := s.store.StorageStats(estimateHours, s.config.MaxDatabaseBytes)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	oldest, newest, err := s.store.Bounds()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, map[string]any{
		"estimate_hours": estimateHours,
		"oldest":         oldest,
		"newest":         newest,
		"stats":          stats,
	})
}

func (s *Server) configHoursEstimate() float64 {
	stats, err := s.store.StorageStats(24, s.config.MaxDatabaseBytes)
	if err != nil || stats.EstimatedHoursAtSizeLimit <= 0 {
		return 24
	}
	return stats.EstimatedHoursAtSizeLimit
}

func parseOptionalInt(value string, fallback, minimum, maximum int) (int, error) {
	if value == "" {
		return fallback, nil
	}
	parsed, err := strconv.Atoi(value)
	if err != nil || parsed < minimum || parsed > maximum {
		return 0, fmt.Errorf("limit must be between %d and %d", minimum, maximum)
	}
	return parsed, nil
}

func writeJSON(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(value)
}

func withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		w.Header().Set("Access-Control-Allow-Methods", "GET, OPTIONS")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}
