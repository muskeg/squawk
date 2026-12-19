package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/muskeg/squawk/internal/adsb"
	"github.com/muskeg/squawk/internal/adsbdb"
	"github.com/muskeg/squawk/internal/server"
	"github.com/muskeg/squawk/internal/store"
)

func env(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func envDurationHours(key string, fallback time.Duration) time.Duration {
	value := os.Getenv(key)
	if value == "" {
		return fallback
	}
	hours, err := strconv.ParseFloat(value, 64)
	if err != nil || hours <= 0 {
		log.Printf("ignore invalid %s=%q; using %s", key, value, fallback)
		return fallback
	}
	return time.Duration(hours * float64(time.Hour))
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	dataDir := env("DATA_DIR", "/data")
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		log.Fatalf("create data directory: %v", err)
	}

	dbPath := env("DATABASE_PATH", dataDir+"/squawk.db")
	st, err := store.Open(dbPath)
	if err != nil {
		log.Fatalf("open database: %v", err)
	}
	defer st.Close()

	receiverLat := 45.5017
	receiverLon := -73.5673
	maxRangeKm := 800.0
	if value := os.Getenv("RECEIVER_LAT"); value != "" {
		if parsed, err := strconv.ParseFloat(value, 64); err == nil {
			receiverLat = parsed
		}
	}
	if value := os.Getenv("RECEIVER_LON"); value != "" {
		if parsed, err := strconv.ParseFloat(value, 64); err == nil {
			receiverLon = parsed
		}
	}
	if value := os.Getenv("MAX_RANGE_KM"); value != "" {
		if parsed, err := strconv.ParseFloat(value, 64); err == nil && parsed > 0 {
			maxRangeKm = parsed
		}
	}
	maxDatabaseGB := 10.0
	if value := os.Getenv("MAX_DATABASE_GB"); value != "" {
		if parsed, err := strconv.ParseFloat(value, 64); err == nil && parsed > 0 {
			maxDatabaseGB = parsed
		}
	}
	maxDatabaseBytes := int64(maxDatabaseGB * 1024 * 1024 * 1024)
	staleAfter := 2 * time.Minute
	if value := os.Getenv("STALE_AFTER_SECONDS"); value != "" {
		if parsed, err := strconv.Atoi(value); err == nil && parsed >= 10 {
			staleAfter = time.Duration(parsed) * time.Second
		}
	}
	tracker := adsb.NewTracker(adsb.Reference{
		Latitude: receiverLat, Longitude: receiverLon,
	})
	tracker.SetPositionStaleAfter(staleAfter)
	host := env("BEAST_HOST", "rajio.home.muskegg.com")
	port := env("BEAST_PORT", "30005")
	go adsb.Ingest(ctx, host+":"+port, tracker, st)
	go tracker.Prune(ctx, staleAfter)
	go st.PruneLoop(ctx, maxDatabaseBytes)

	metadata, err := adsbdb.New(st, adsbdb.Config{
		BaseURL:        env("ADSBDB_BASE_URL", "https://api.adsbdb.com"),
		PositiveTTL:    envDurationHours("ADSBDB_CACHE_TTL_HOURS", 30*24*time.Hour),
		NegativeTTL:    envDurationHours("ADSBDB_NEGATIVE_CACHE_TTL_HOURS", 24*time.Hour),
		RouteTTL:       envDurationHours("ADSBDB_ROUTE_CACHE_TTL_HOURS", 6*time.Hour),
		RequestTimeout: 5 * time.Second,
	})
	if err != nil {
		log.Fatalf("configure adsbdb: %v", err)
	}

	api := server.New(tracker, st, server.Config{
		BeastHost:        host,
		BeastPort:        port,
		ReceiverLat:      receiverLat,
		ReceiverLon:      receiverLon,
		MaxRangeKm:       maxRangeKm,
		MaxDatabaseBytes: maxDatabaseBytes,
		StaleAfter:       staleAfter,
		ADSBDB:           metadata,
	})

	httpPort := env("HTTP_PORT", "8081")
	log.Printf("Squawk API listening on :%s", httpPort)
	srv := &http.Server{Addr: ":" + httpPort, Handler: api, ReadHeaderTimeout: 10 * time.Second}

	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			log.Printf("HTTP shutdown: %v", err)
		}
	}()

	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("HTTP server: %v", err)
	}
}
