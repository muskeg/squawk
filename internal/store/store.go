package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"math"
	"os"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"
)

const bytesPerGiB = 1024 * 1024 * 1024

type Observation struct {
	Hex                  string
	Callsign             string
	Category             int
	Squawk               string
	Latitude             *float64
	Longitude            *float64
	Altitude             *int
	GeometricAltitude    *int
	SelectedAltitudeMCP  *int
	SelectedAltitudeFMS  *int
	SelectedHeading      *float64
	TargetAltitudeSource string
	QNH                  *float64
	Speed                *float64
	Heading              *float64
	VerticalRate         *int
	NavModes             []string
	Emergency            string
	ADSBVersion          *int
	NACP                 *int
	NICBaro              *int
	SIL                  *int
	GVA                  *int
	SDA                  *int
	PositionSource       string
	PositionSeenAt       time.Time
	RSSI                 *float64
	OnGround             bool
	SeenAt               time.Time
	RawHex               string
}

type Store struct {
	db               *sql.DB
	path             string
	observationQueue chan Observation
	writerStop       chan struct{}
	writerDone       chan struct{}
	enqueueMu        sync.RWMutex
	closing          bool
	closeOnce        sync.Once
	closeErr         error
}

func Open(path string) (*Store, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetConnMaxLifetime(time.Hour)
	if _, err := db.Exec(`
		PRAGMA journal_mode = WAL;
		PRAGMA synchronous = NORMAL;
		PRAGMA busy_timeout = 5000;
		PRAGMA auto_vacuum = INCREMENTAL;
	`); err != nil {
		db.Close()
		return nil, fmt.Errorf("configure sqlite: %w", err)
	}

	schema := `
	CREATE TABLE IF NOT EXISTS schema_migrations (
		version INTEGER PRIMARY KEY,
		applied_at TEXT NOT NULL
	);
	CREATE TABLE IF NOT EXISTS observations (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		hex TEXT NOT NULL,
		callsign TEXT,
		category INTEGER,
		squawk TEXT,
		latitude REAL,
		longitude REAL,
		altitude INTEGER,
		geometric_altitude INTEGER,
		selected_altitude_mcp INTEGER,
		selected_altitude_fms INTEGER,
		selected_heading REAL,
		target_altitude_source TEXT,
		qnh_hpa REAL,
		speed REAL,
		heading REAL,
		vertical_rate INTEGER,
		nav_modes TEXT,
		emergency TEXT,
		adsb_version INTEGER,
		nacp INTEGER,
		nic_baro INTEGER,
		sil INTEGER,
		gva INTEGER,
		sda INTEGER,
		position_source TEXT,
		position_seen_at TEXT,
		rssi REAL,
		on_ground INTEGER NOT NULL DEFAULT 0,
		seen_at TEXT NOT NULL,
		raw_hex TEXT
	);
	CREATE INDEX IF NOT EXISTS idx_observations_hex_seen ON observations(hex, seen_at DESC);
	CREATE INDEX IF NOT EXISTS idx_observations_seen ON observations(seen_at DESC);
	CREATE TABLE IF NOT EXISTS metadata_cache (
		provider TEXT NOT NULL,
		cache_key TEXT NOT NULL,
		payload TEXT NOT NULL,
		fetched_at TEXT NOT NULL,
		expires_at TEXT NOT NULL,
		PRIMARY KEY (provider, cache_key)
	);
	`
	if _, err := db.Exec(schema); err != nil {
		db.Close()
		return nil, fmt.Errorf("create schema: %w", err)
	}

	store := &Store{
		db:               db,
		path:             path,
		observationQueue: make(chan Observation, 10_000),
		writerStop:       make(chan struct{}),
		writerDone:       make(chan struct{}),
	}
	if err := store.migrate(); err != nil {
		db.Close()
		return nil, err
	}
	go store.writeObservations()
	return store, nil
}

func (s *Store) migrate() error {
	columns := map[string]string{
		"category":               "INTEGER",
		"geometric_altitude":     "INTEGER",
		"target_altitude_source": "TEXT",
		"nav_modes":              "TEXT",
		"emergency":              "TEXT",
		"adsb_version":           "INTEGER",
		"nacp":                   "INTEGER",
		"nic_baro":               "INTEGER",
		"sil":                    "INTEGER",
		"gva":                    "INTEGER",
		"sda":                    "INTEGER",
		"position_source":        "TEXT",
		"position_seen_at":       "TEXT",
		"rssi":                   "REAL",
	}
	for name, columnType := range columns {
		exists, err := s.columnExists("observations", name)
		if err != nil {
			return fmt.Errorf("inspect observations: %w", err)
		}
		if !exists {
			if _, err := s.db.Exec("ALTER TABLE observations ADD COLUMN " + name + " " + columnType); err != nil {
				return fmt.Errorf("add observations.%s: %w", name, err)
			}
		}
	}
	_, err := s.db.Exec(
		"INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (1, ?)",
		time.Now().UTC().Format(time.RFC3339Nano),
	)
	if err != nil {
		return err
	}
	return s.normalizeObservationTimes()
}

const observationTimeLayout = "2006-01-02T15:04:05.000000000Z"

func observationTime(value time.Time) string {
	return value.UTC().Format(observationTimeLayout)
}

func (s *Store) normalizeObservationTimes() error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var applied bool
	if err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 2)").Scan(&applied); err != nil {
		return err
	}
	if applied {
		return tx.Commit()
	}
	var invalid int
	if err := tx.QueryRow(`
		SELECT COUNT(*) FROM observations WHERE NOT (
			seen_at GLOB '????-??-??T??:??:??Z'
			OR (seen_at GLOB '????-??-??T??:??:??.*Z'
				AND length(seen_at) BETWEEN 22 AND 30
				AND substr(seen_at, 21, length(seen_at)-21) NOT GLOB '*[^0-9]*')
		)`).Scan(&invalid); err != nil {
		return err
	}
	if invalid != 0 {
		return fmt.Errorf("normalize observation times: %d timestamps are not UTC RFC3339", invalid)
	}
	if _, err := tx.Exec(`
		UPDATE observations SET seen_at =
			substr(seen_at, 1, 19) || '.' ||
			substr(CASE WHEN substr(seen_at, 20, 1) = '.'
				THEN substr(seen_at, 21, length(seen_at)-21) ELSE '' END || '000000000', 1, 9) || 'Z'
		WHERE length(seen_at) != 30`); err != nil {
		return fmt.Errorf("normalize observation times: %w", err)
	}
	if _, err := tx.Exec("INSERT INTO schema_migrations(version, applied_at) VALUES (2, ?)", time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) columnExists(table, column string) (bool, error) {
	rows, err := s.db.Query("PRAGMA table_info(" + table + ")")
	if err != nil {
		return false, err
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var name, columnType string
		var notNull, primaryKey int
		var defaultValue sql.NullString
		if err := rows.Scan(&cid, &name, &columnType, &notNull, &defaultValue, &primaryKey); err != nil {
			return false, err
		}
		if name == column {
			return true, nil
		}
	}
	return false, rows.Err()
}

func (s *Store) Close() error {
	s.closeOnce.Do(func() {
		s.enqueueMu.Lock()
		s.closing = true
		close(s.writerStop)
		s.enqueueMu.Unlock()
		<-s.writerDone
		s.closeErr = s.db.Close()
	})
	return s.closeErr
}

type MetadataCacheEntry struct {
	Payload   []byte
	FetchedAt time.Time
	ExpiresAt time.Time
}

func (s *Store) GetMetadataCache(provider, key string) (MetadataCacheEntry, bool, error) {
	var payload, fetchedAt, expiresAt string
	err := s.db.QueryRow(`
		SELECT payload, fetched_at, expires_at
		FROM metadata_cache
		WHERE provider = ? AND cache_key = ?`,
		provider, key,
	).Scan(&payload, &fetchedAt, &expiresAt)
	if err == sql.ErrNoRows {
		return MetadataCacheEntry{}, false, nil
	}
	if err != nil {
		return MetadataCacheEntry{}, false, err
	}
	fetched, err := time.Parse(time.RFC3339Nano, fetchedAt)
	if err != nil {
		return MetadataCacheEntry{}, false, fmt.Errorf("parse metadata fetched time: %w", err)
	}
	expires, err := time.Parse(time.RFC3339Nano, expiresAt)
	if err != nil {
		return MetadataCacheEntry{}, false, fmt.Errorf("parse metadata expiry time: %w", err)
	}
	return MetadataCacheEntry{
		Payload: []byte(payload), FetchedAt: fetched.UTC(), ExpiresAt: expires.UTC(),
	}, true, nil
}

func (s *Store) PutMetadataCache(provider, key string, entry MetadataCacheEntry) error {
	_, err := s.db.Exec(`
		INSERT INTO metadata_cache (provider, cache_key, payload, fetched_at, expires_at)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(provider, cache_key) DO UPDATE SET
			payload = excluded.payload,
			fetched_at = excluded.fetched_at,
			expires_at = excluded.expires_at`,
		provider, key, string(entry.Payload),
		entry.FetchedAt.UTC().Format(time.RFC3339Nano),
		entry.ExpiresAt.UTC().Format(time.RFC3339Nano),
	)
	return err
}

const insertObservationSQL = `
	INSERT INTO observations (
		hex, callsign, category, squawk, latitude, longitude, altitude,
		geometric_altitude, selected_altitude_mcp, selected_altitude_fms,
		selected_heading, target_altitude_source, qnh_hpa, speed, heading,
		vertical_rate, nav_modes, emergency, adsb_version, nacp, nic_baro,
		sil, gva, sda, position_source, position_seen_at, rssi, on_ground, seen_at, raw_hex
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`

type sqlExecer interface {
	Exec(query string, args ...any) (sql.Result, error)
}

func insertObservation(execer sqlExecer, obs Observation) error {
	navModes, err := json.Marshal(obs.NavModes)
	if err != nil {
		return fmt.Errorf("encode navigation modes: %w", err)
	}
	positionSeenAt := ""
	if !obs.PositionSeenAt.IsZero() {
		positionSeenAt = observationTime(obs.PositionSeenAt)
	}
	_, err = execer.Exec(insertObservationSQL,
		obs.Hex, nullableString(obs.Callsign), nullableInt(obs.Category), nullableString(obs.Squawk),
		obs.Latitude, obs.Longitude, obs.Altitude, obs.GeometricAltitude,
		obs.SelectedAltitudeMCP, obs.SelectedAltitudeFMS, obs.SelectedHeading,
		nullableString(obs.TargetAltitudeSource), obs.QNH, obs.Speed, obs.Heading,
		obs.VerticalRate, nullableJSON(navModes), nullableString(obs.Emergency),
		obs.ADSBVersion, obs.NACP, obs.NICBaro, obs.SIL, obs.GVA, obs.SDA,
		nullableString(obs.PositionSource), nullableString(positionSeenAt), obs.RSSI, boolInt(obs.OnGround),
		observationTime(obs.SeenAt), nullableString(obs.RawHex),
	)
	return err
}

func (s *Store) InsertObservation(obs Observation) error {
	return insertObservation(s.db, obs)
}

// QueueObservation keeps the ingestion path independent from SQLite commit
// latency while preserving a bounded, durable-on-close write queue.
func (s *Store) QueueObservation(obs Observation) error {
	s.enqueueMu.RLock()
	defer s.enqueueMu.RUnlock()
	if s.closing {
		return fmt.Errorf("store is closing")
	}
	select {
	case s.observationQueue <- obs:
		return nil
	case <-s.writerStop:
		return fmt.Errorf("store is closing")
	}
}

func (s *Store) writeObservations() {
	defer close(s.writerDone)
	const (
		maxBatchSize = 256
		maxBatchWait = 25 * time.Millisecond
	)

	for {
		var batch []Observation
		select {
		case observation := <-s.observationQueue:
			batch = append(batch, observation)
		case <-s.writerStop:
			s.flushObservationQueue()
			return
		}

		timer := time.NewTimer(maxBatchWait)
	collect:
		for len(batch) < maxBatchSize {
			select {
			case observation := <-s.observationQueue:
				batch = append(batch, observation)
			case <-timer.C:
				break collect
			case <-s.writerStop:
				if !timer.Stop() {
					<-timer.C
				}
				batch = append(batch, s.drainObservationQueue(maxBatchSize-len(batch))...)
				s.insertObservationBatch(batch)
				s.flushObservationQueue()
				return
			}
		}
		if !timer.Stop() {
			select {
			case <-timer.C:
			default:
			}
		}
		s.insertObservationBatch(batch)
	}
}

func (s *Store) drainObservationQueue(limit int) []Observation {
	observation := make([]Observation, 0, limit)
	for len(observation) < limit {
		select {
		case item := <-s.observationQueue:
			observation = append(observation, item)
		default:
			return observation
		}
	}
	return observation
}

func (s *Store) flushObservationQueue() {
	for {
		batch := s.drainObservationQueue(256)
		if len(batch) == 0 {
			return
		}
		s.insertObservationBatch(batch)
	}
}

func (s *Store) insertObservationBatch(batch []Observation) {
	if len(batch) == 0 {
		return
	}
	transaction, err := s.db.Begin()
	if err != nil {
		log.Printf("begin observation batch: %v", err)
		return
	}
	for _, observation := range batch {
		if err := insertObservation(transaction, observation); err != nil {
			_ = transaction.Rollback()
			log.Printf("persist observation for %s: %v", observation.Hex, err)
			return
		}
	}
	if err := transaction.Commit(); err != nil {
		log.Printf("commit observation batch: %v", err)
	}
}

func nullableString(value string) any {
	if value == "" {
		return nil
	}
	return value
}

func nullableInt(value int) any {
	if value == 0 {
		return nil
	}
	return value
}

func nullableJSON(value []byte) any {
	if string(value) == "null" || string(value) == "[]" {
		return nil
	}
	return string(value)
}

func boolInt(value bool) int {
	if value {
		return 1
	}
	return 0
}

func (s *Store) PruneLoop(ctx context.Context, maxBytes int64) {
	ticker := time.NewTicker(5 * time.Minute)
	defer ticker.Stop()
	s.prune(maxBytes)
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.prune(maxBytes)
		}
	}
}

func (s *Store) prune(maxBytes int64) {
	if maxBytes <= 0 {
		return
	}

	for {
		stats, err := s.storageStats()
		if err != nil {
			fmt.Printf("measure database size: %v\n", err)
			return
		}
		if stats.liveBytes <= maxBytes || stats.observations == 0 {
			break
		}
		keep := int64(float64(maxBytes) / float64(stats.liveBytes) * float64(stats.observations))
		deleteCount := stats.observations - keep
		if deleteCount < 100 {
			deleteCount = 100
		}
		if deleteCount > stats.observations {
			deleteCount = stats.observations
		}
		if _, err := s.db.Exec(`
			DELETE FROM observations
			WHERE id IN (SELECT id FROM observations ORDER BY seen_at ASC, id ASC LIMIT ?)`,
			deleteCount,
		); err != nil {
			fmt.Printf("prune observations by size: %v\n", err)
			return
		}
	}
	_, _ = s.db.Exec("PRAGMA incremental_vacuum")
}

type HistoryPoint struct {
	Hex                  string     `json:"hex"`
	Callsign             string     `json:"callsign,omitempty"`
	Category             int        `json:"category,omitempty"`
	Squawk               string     `json:"squawk,omitempty"`
	Latitude             *float64   `json:"latitude,omitempty"`
	Longitude            *float64   `json:"longitude,omitempty"`
	Altitude             *int       `json:"altitude,omitempty"`
	GeometricAltitude    *int       `json:"geometric_altitude,omitempty"`
	Speed                *float64   `json:"speed,omitempty"`
	Heading              *float64   `json:"heading,omitempty"`
	VerticalRate         *int       `json:"vertical_rate,omitempty"`
	SelectedAltitudeMCP  *int       `json:"selected_altitude_mcp,omitempty"`
	SelectedAltitudeFMS  *int       `json:"selected_altitude_fms,omitempty"`
	SelectedHeading      *float64   `json:"selected_heading,omitempty"`
	TargetAltitudeSource string     `json:"target_altitude_source,omitempty"`
	QNH                  *float64   `json:"qnh_hpa,omitempty"`
	NavModes             []string   `json:"nav_modes,omitempty"`
	Emergency            string     `json:"emergency,omitempty"`
	ADSBVersion          *int       `json:"adsb_version,omitempty"`
	NACP                 *int       `json:"nacp,omitempty"`
	NICBaro              *int       `json:"nic_baro,omitempty"`
	SIL                  *int       `json:"sil,omitempty"`
	GVA                  *int       `json:"gva,omitempty"`
	SDA                  *int       `json:"sda,omitempty"`
	PositionSource       string     `json:"position_source,omitempty"`
	PositionSeenAt       *time.Time `json:"position_seen_at,omitempty"`
	RSSI                 *float64   `json:"rssi,omitempty"`
	OnGround             bool       `json:"on_ground"`
	SeenAt               time.Time  `json:"seen_at"`
	Messages             int        `json:"messages"`
}

const historyColumns = `
	hex, callsign, category, squawk, latitude, longitude, altitude,
	geometric_altitude, selected_altitude_mcp, selected_altitude_fms,
	selected_heading, target_altitude_source, qnh_hpa, speed, heading,
	vertical_rate, nav_modes, emergency, adsb_version, nacp, nic_baro,
	sil, gva, sda, position_source, position_seen_at, rssi, on_ground, seen_at
`

func (s *Store) History(hexCode string, from, to time.Time, limit int) ([]HistoryPoint, error) {
	if limit <= 0 || limit > 10000 {
		limit = 1000
	}
	query := `
		SELECT ` + historyColumns + `
		FROM observations
		WHERE hex = ? AND seen_at >= ? AND seen_at <= ?
		ORDER BY seen_at DESC, id DESC
		LIMIT ?`
	rows, err := s.db.Query(
		query,
		hexCode,
		observationTime(from),
		observationTime(to),
		limit,
	)
	if err != nil {
		return nil, err
	}
	points, err := scanHistoryRows(rows)
	if err != nil {
		return nil, err
	}
	for left, right := 0, len(points)-1; left < right; left, right = left+1, right-1 {
		points[left], points[right] = points[right], points[left]
	}
	return points, nil
}

func (s *Store) Histories(hexCodes []string, from, to time.Time, limit int) (map[string][]HistoryPoint, error) {
	result := make(map[string][]HistoryPoint, len(hexCodes))
	if len(hexCodes) > 500 {
		return nil, fmt.Errorf("too many aircraft")
	}
	if limit <= 0 || limit > 10000 {
		limit = 1000
	}

	args := make([]any, 0, len(hexCodes)+3)
	hexFilter := ""
	if len(hexCodes) > 0 {
		placeholders := make([]string, len(hexCodes))
		for index, hexCode := range hexCodes {
			placeholders[index] = "?"
			args = append(args, hexCode)
		}
		hexFilter = "WHERE hex IN (" + strings.Join(placeholders, ",") + `)
				AND `
	} else {
		hexFilter = "WHERE "
	}
	args = append(args,
		observationTime(from),
		observationTime(to),
		limit,
	)
	query := `
		WITH ranked AS (
			SELECT ` + historyColumns + `,
				ROW_NUMBER() OVER (
					PARTITION BY hex ORDER BY seen_at DESC, id DESC
				) AS row_number
			FROM observations
			` + hexFilter + `seen_at >= ? AND seen_at <= ?
		)
		SELECT ` + historyColumns + `
		FROM ranked
		WHERE row_number <= ?
		ORDER BY hex, seen_at DESC, row_number`
	rows, err := s.db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	points, err := scanHistoryRows(rows)
	if err != nil {
		return nil, err
	}
	for _, point := range points {
		result[point.Hex] = append(result[point.Hex], point)
	}
	for hexCode := range result {
		track := result[hexCode]
		for left, right := 0, len(track)-1; left < right; left, right = left+1, right-1 {
			track[left], track[right] = track[right], track[left]
		}
		result[hexCode] = track
	}
	for _, hexCode := range hexCodes {
		if _, ok := result[hexCode]; !ok {
			result[hexCode] = []HistoryPoint{}
		}
	}
	return result, nil
}

func (s *Store) At(at time.Time, staleAfter time.Duration) ([]HistoryPoint, error) {
	query := `
		WITH active_hexes AS (
			SELECT DISTINCT hex
			FROM observations
			WHERE seen_at <= ? AND seen_at >= ?
		)
		SELECT ` + qualifiedHistoryColumns("observation") + `
		FROM observations AS observation
		JOIN active_hexes
			ON observation.id = (
				SELECT latest.id
				FROM observations AS latest
				WHERE latest.hex = active_hexes.hex
					AND latest.seen_at <= ?
					AND latest.seen_at >= ?
				ORDER BY latest.seen_at DESC, latest.id DESC
				LIMIT 1
			)
		ORDER BY observation.hex`
	rows, err := s.db.Query(
		query,
		observationTime(at),
		observationTime(at.Add(-staleAfter)),
		observationTime(at),
		observationTime(at.Add(-staleAfter)),
	)
	if err != nil {
		return nil, err
	}
	points, err := scanHistoryRows(rows)
	if err != nil {
		return nil, err
	}
	for index := range points {
		point := &points[index]
		if point.PositionSeenAt != nil && at.Sub(*point.PositionSeenAt) > staleAfter {
			point.Latitude, point.Longitude = nil, nil
			point.PositionSource = ""
		}
	}
	return points, nil
}

func qualifiedHistoryColumns(alias string) string {
	columns := strings.Split(strings.TrimSpace(historyColumns), ",")
	for index := range columns {
		columns[index] = alias + "." + strings.TrimSpace(columns[index])
	}
	return strings.Join(columns, ", ")
}

func (s *Store) Bounds() (time.Time, time.Time, error) {
	var oldestValue, newestValue sql.NullString
	if err := s.db.QueryRow(
		"SELECT MIN(seen_at), MAX(seen_at) FROM observations",
	).Scan(&oldestValue, &newestValue); err != nil {
		return time.Time{}, time.Time{}, err
	}
	if !oldestValue.Valid || !newestValue.Valid {
		return time.Time{}, time.Time{}, nil
	}
	oldest, err := time.Parse(time.RFC3339Nano, oldestValue.String)
	if err != nil {
		return time.Time{}, time.Time{}, err
	}
	newest, err := time.Parse(time.RFC3339Nano, newestValue.String)
	if err != nil {
		return time.Time{}, time.Time{}, err
	}
	return oldest.UTC(), newest.UTC(), nil
}

func (s *Store) MaxDistanceFrom(latitude, longitude float64) (float64, error) {
	rows, err := s.db.Query(`
		SELECT hex, latitude, longitude, position_source, seen_at, position_seen_at
		FROM observations
		WHERE latitude IS NOT NULL AND longitude IS NOT NULL
		ORDER BY hex, seen_at, id`)
	if err != nil {
		return 0, err
	}
	defer rows.Close()

	type trackPosition struct {
		latitude  float64
		longitude float64
		seenAt    time.Time
		confirmed bool
	}
	lastByAircraft := make(map[string]trackPosition)
	maxDistance := 0.0
	for rows.Next() {
		var hexCode string
		var positionSource, positionSeenAt sql.NullString
		var seenAtValue string
		var aircraftLatitude, aircraftLongitude float64
		if err := rows.Scan(
			&hexCode,
			&aircraftLatitude,
			&aircraftLongitude,
			&positionSource,
			&seenAtValue,
			&positionSeenAt,
		); err != nil {
			return 0, err
		}
		if positionSeenAt.Valid {
			seenAtValue = positionSeenAt.String
		}
		seenAt, err := time.Parse(time.RFC3339Nano, seenAtValue)
		if err != nil {
			return 0, fmt.Errorf("parse observation time %q: %w", seenAtValue, err)
		}
		previous, hasPrevious := lastByAircraft[hexCode]
		confirmed := positionSource.Valid && positionSource.String == "global"
		if hasPrevious && previous.confirmed {
			elapsed := seenAt.Sub(previous.seenAt).Hours()
			movement := haversineKm(
				previous.latitude,
				previous.longitude,
				aircraftLatitude,
				aircraftLongitude,
			)
			if elapsed == 0 && movement == 0 {
				continue
			}
			if elapsed <= 0 || movement/elapsed > MaxPositionSpeedKmh {
				continue
			}
			confirmed = true
		}
		lastByAircraft[hexCode] = trackPosition{
			latitude:  aircraftLatitude,
			longitude: aircraftLongitude,
			seenAt:    seenAt,
			confirmed: confirmed,
		}
		if !confirmed {
			continue
		}
		distance := haversineKm(latitude, longitude, aircraftLatitude, aircraftLongitude)
		if distance > maxDistance {
			maxDistance = distance
		}
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}
	return maxDistance, nil
}

// MaxPositionSpeedKmh is the fastest movement between two positions considered physically plausible.
const MaxPositionSpeedKmh = 1200.0

func haversineKm(lat1, lon1, lat2, lon2 float64) float64 {
	const earthRadiusKm = 6371.0
	toRadians := func(value float64) float64 { return value * math.Pi / 180 }
	deltaLatitude := toRadians(lat2 - lat1)
	deltaLongitude := toRadians(lon2 - lon1)
	a := math.Sin(deltaLatitude/2)*math.Sin(deltaLatitude/2) +
		math.Cos(toRadians(lat1))*math.Cos(toRadians(lat2))*
			math.Sin(deltaLongitude/2)*math.Sin(deltaLongitude/2)
	a = math.Max(0, math.Min(1, a))
	return earthRadiusKm * 2 * math.Atan2(math.Sqrt(a), math.Sqrt(1-a))
}

func scanHistoryRows(rows *sql.Rows) ([]HistoryPoint, error) {
	defer rows.Close()
	points := make([]HistoryPoint, 0)
	for rows.Next() {
		var point HistoryPoint
		var callsign, squawk, targetSource, navModes, emergency, positionSource, positionSeenAt sql.NullString
		var category sql.NullInt64
		var onGround int
		var seenAt string
		if err := rows.Scan(
			&point.Hex, &callsign, &category, &squawk, &point.Latitude, &point.Longitude,
			&point.Altitude, &point.GeometricAltitude, &point.SelectedAltitudeMCP,
			&point.SelectedAltitudeFMS, &point.SelectedHeading, &targetSource, &point.QNH,
			&point.Speed, &point.Heading, &point.VerticalRate, &navModes, &emergency,
			&point.ADSBVersion, &point.NACP, &point.NICBaro, &point.SIL, &point.GVA,
			&point.SDA, &positionSource, &positionSeenAt, &point.RSSI, &onGround, &seenAt,
		); err != nil {
			return nil, err
		}
		parsed, err := time.Parse(time.RFC3339Nano, seenAt)
		if err != nil {
			return nil, fmt.Errorf("parse observation time %q: %w", seenAt, err)
		}
		point.SeenAt = parsed.UTC()
		if positionSeenAt.Valid {
			positionTime, err := time.Parse(time.RFC3339Nano, positionSeenAt.String)
			if err != nil {
				return nil, fmt.Errorf("parse position time %q: %w", positionSeenAt.String, err)
			}
			positionTime = positionTime.UTC()
			point.PositionSeenAt = &positionTime
		}
		point.Callsign = callsign.String
		point.Category = int(category.Int64)
		point.Squawk = squawk.String
		point.TargetAltitudeSource = targetSource.String
		point.Emergency = emergency.String
		point.PositionSource = positionSource.String
		point.OnGround = onGround == 1
		if navModes.Valid && navModes.String != "" {
			if err := json.Unmarshal([]byte(navModes.String), &point.NavModes); err != nil {
				return nil, fmt.Errorf("decode navigation modes: %w", err)
			}
		}
		points = append(points, point)
	}
	return points, rows.Err()
}

type StorageStats struct {
	DatabaseBytes             int64     `json:"database_bytes"`
	LiveBytes                 int64     `json:"live_bytes"`
	MaxDatabaseBytes          int64     `json:"max_database_bytes"`
	Observations              int64     `json:"observations"`
	AverageObservationBytes   int64     `json:"average_observation_bytes"`
	ObservationsPerHour       float64   `json:"observations_per_hour"`
	EstimatedRetentionBytes   int64     `json:"estimated_retention_bytes"`
	EstimatedHoursAtSizeLimit float64   `json:"estimated_hours_at_size_limit"`
	OldestObservation         time.Time `json:"oldest_observation,omitempty"`
	NewestObservation         time.Time `json:"newest_observation,omitempty"`
}

type storageCounts struct {
	liveBytes    int64
	observations int64
	oldest       time.Time
	newest       time.Time
}

func (s *Store) storageStats() (storageCounts, error) {
	var pageSize, pageCount, freePages int64
	if err := s.db.QueryRow("PRAGMA page_size").Scan(&pageSize); err != nil {
		return storageCounts{}, err
	}
	if err := s.db.QueryRow("PRAGMA page_count").Scan(&pageCount); err != nil {
		return storageCounts{}, err
	}
	if err := s.db.QueryRow("PRAGMA freelist_count").Scan(&freePages); err != nil {
		return storageCounts{}, err
	}
	var count int64
	var oldestValue, newestValue sql.NullString
	if err := s.db.QueryRow(
		"SELECT COUNT(*), MIN(seen_at), MAX(seen_at) FROM observations",
	).Scan(&count, &oldestValue, &newestValue); err != nil {
		return storageCounts{}, err
	}
	stats := storageCounts{liveBytes: (pageCount - freePages) * pageSize, observations: count}
	if oldestValue.Valid {
		if oldest, err := time.Parse(time.RFC3339Nano, oldestValue.String); err == nil {
			stats.oldest = oldest.UTC()
		}
	}
	if newestValue.Valid {
		if newest, err := time.Parse(time.RFC3339Nano, newestValue.String); err == nil {
			stats.newest = newest.UTC()
		}
	}
	return stats, nil
}

func (s *Store) StorageStats(estimateHours float64, maxBytes int64) (StorageStats, error) {
	counts, err := s.storageStats()
	if err != nil {
		return StorageStats{}, err
	}
	var databaseBytes int64
	for _, path := range []string{s.path, s.path + "-wal"} {
		info, statErr := os.Stat(path)
		if statErr == nil {
			databaseBytes += info.Size()
		} else if !os.IsNotExist(statErr) {
			return StorageStats{}, statErr
		}
	}
	stats := StorageStats{
		DatabaseBytes:     databaseBytes,
		LiveBytes:         counts.liveBytes,
		MaxDatabaseBytes:  maxBytes,
		Observations:      counts.observations,
		OldestObservation: counts.oldest,
		NewestObservation: counts.newest,
	}
	if counts.observations == 0 {
		return stats, nil
	}
	stats.AverageObservationBytes = int64(math.Ceil(float64(counts.liveBytes) / float64(counts.observations)))
	durationHours := counts.newest.Sub(counts.oldest).Hours()
	if durationHours < 1.0 {
		durationHours = 1.0
	}
	stats.ObservationsPerHour = float64(counts.observations) / durationHours
	hourlyBytes := stats.ObservationsPerHour * float64(stats.AverageObservationBytes)
	stats.EstimatedRetentionBytes = int64(math.Ceil(hourlyBytes * estimateHours))
	if hourlyBytes > 0 && maxBytes > 0 {
		stats.EstimatedHoursAtSizeLimit = float64(maxBytes) / hourlyBytes
	}
	return stats, nil
}

func FormatGiB(bytes int64) string {
	return strings.TrimRight(strings.TrimRight(fmt.Sprintf("%.2f", float64(bytes)/bytesPerGiB), "0"), ".") + " GiB"
}
