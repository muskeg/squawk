package adsbdb

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/muskeg/squawk/internal/store"
)

const provider = "adsbdb"

type Aircraft struct {
	Type                       string `json:"type,omitempty"`
	ICAOType                   string `json:"icao_type,omitempty"`
	Manufacturer               string `json:"manufacturer,omitempty"`
	ModeS                      string `json:"mode_s"`
	Registration               string `json:"registration,omitempty"`
	RegisteredOwnerCountryISO  string `json:"registered_owner_country_iso_name,omitempty"`
	RegisteredOwnerCountryName string `json:"registered_owner_country_name,omitempty"`
	RegisteredOwnerFlagCode    string `json:"registered_owner_operator_flag_code,omitempty"`
	RegisteredOwner            string `json:"registered_owner,omitempty"`
	PhotoURL                   string `json:"url_photo,omitempty"`
	PhotoThumbnailURL          string `json:"url_photo_thumbnail,omitempty"`
}

type Result struct {
	Found       bool      `json:"found"`
	Aircraft    *Aircraft `json:"aircraft,omitempty"`
	Source      string    `json:"source"`
	FetchedAt   time.Time `json:"fetched_at"`
	ExpiresAt   time.Time `json:"expires_at,omitempty"`
	CacheStatus string    `json:"cache_status"`
	Stale       bool      `json:"stale,omitempty"`
}

type Airport struct {
	CountryISO   string  `json:"country_iso_name,omitempty"`
	CountryName  string  `json:"country_name,omitempty"`
	Elevation    int     `json:"elevation,omitempty"`
	IATA         string  `json:"iata_code,omitempty"`
	ICAO         string  `json:"icao_code,omitempty"`
	Latitude     float64 `json:"latitude,omitempty"`
	Longitude    float64 `json:"longitude,omitempty"`
	Municipality string  `json:"municipality,omitempty"`
	Name         string  `json:"name,omitempty"`
}

type Airline struct {
	Name     string `json:"name,omitempty"`
	ICAO     string `json:"icao,omitempty"`
	IATA     string `json:"iata,omitempty"`
	Country  string `json:"country,omitempty"`
	ISO      string `json:"country_iso,omitempty"`
	Callsign string `json:"callsign,omitempty"`
}

type Route struct {
	Callsign     string   `json:"callsign"`
	CallsignICAO string   `json:"callsign_icao,omitempty"`
	CallsignIATA string   `json:"callsign_iata,omitempty"`
	Airline      *Airline `json:"airline,omitempty"`
	Origin       *Airport `json:"origin,omitempty"`
	Destination  *Airport `json:"destination,omitempty"`
}

type RouteResult struct {
	Found       bool      `json:"found"`
	Route       *Route    `json:"route,omitempty"`
	Source      string    `json:"source"`
	FetchedAt   time.Time `json:"fetched_at"`
	ExpiresAt   time.Time `json:"expires_at,omitempty"`
	CacheStatus string    `json:"cache_status"`
	Stale       bool      `json:"stale,omitempty"`
}

type Config struct {
	BaseURL        string
	PositiveTTL    time.Duration
	NegativeTTL    time.Duration
	RouteTTL       time.Duration
	RequestTimeout time.Duration
	HTTPClient     *http.Client
	Now            func() time.Time
}

type Cache interface {
	GetMetadataCache(provider, key string) (store.MetadataCacheEntry, bool, error)
	PutMetadataCache(provider, key string, entry store.MetadataCacheEntry) error
}

type Service struct {
	cache          Cache
	baseURL        string
	positiveTTL    time.Duration
	negativeTTL    time.Duration
	routeTTL       time.Duration
	client         *http.Client
	requestTimeout time.Duration
	now            func() time.Time
	mu             sync.Mutex
	inflight       map[string]*lookupCall
}

type lookupCall struct {
	done   chan struct{}
	result Result
	err    error
}

func New(cache Cache, config Config) (*Service, error) {
	baseURL := strings.TrimSpace(config.BaseURL)
	if baseURL == "" {
		baseURL = "https://api.adsbdb.com"
	}
	baseURL = strings.TrimRight(baseURL, "/")
	parsed, err := url.Parse(baseURL)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return nil, fmt.Errorf("invalid adsbdb base URL %q", config.BaseURL)
	}
	positiveTTL := config.PositiveTTL
	if positiveTTL <= 0 {
		positiveTTL = 30 * 24 * time.Hour
	}
	negativeTTL := config.NegativeTTL
	if negativeTTL <= 0 {
		negativeTTL = 24 * time.Hour
	}
	routeTTL := config.RouteTTL
	if routeTTL <= 0 {
		routeTTL = 6 * time.Hour
	}
	requestTimeout := config.RequestTimeout
	if requestTimeout <= 0 {
		requestTimeout = 5 * time.Second
	}
	client := config.HTTPClient
	if client == nil {
		client = http.DefaultClient
	}
	now := config.Now
	if now == nil {
		now = time.Now
	}
	return &Service{
		cache: cache, baseURL: baseURL, positiveTTL: positiveTTL,
		negativeTTL: negativeTTL, routeTTL: routeTTL, client: client, requestTimeout: requestTimeout,
		now: now, inflight: make(map[string]*lookupCall),
	}, nil
}

func (s *Service) Lookup(ctx context.Context, hexCode string) (Result, error) {
	hexCode = strings.ToUpper(strings.TrimSpace(hexCode))
	if len(hexCode) != 6 || strings.IndexFunc(hexCode, func(r rune) bool {
		return !((r >= '0' && r <= '9') || (r >= 'A' && r <= 'F'))
	}) >= 0 {
		return Result{}, fmt.Errorf("invalid ICAO hex")
	}

	entry, cached, err := s.cache.GetMetadataCache(provider, hexCode)
	if err != nil {
		return Result{}, fmt.Errorf("read adsbdb cache: %w", err)
	}
	now := s.now().UTC()
	var stale *Result
	if cached {
		result, decodeErr := decodeResult(entry.Payload)
		if decodeErr != nil {
			return Result{}, fmt.Errorf("decode adsbdb cache: %w", decodeErr)
		}
		result.FetchedAt = entry.FetchedAt
		result.ExpiresAt = entry.ExpiresAt
		result.Source = "adsbdb"
		result.CacheStatus = "hit"
		if !entry.ExpiresAt.After(now) {
			staleResult := result
			staleResult.CacheStatus = "stale"
			staleResult.Stale = true
			stale = &staleResult
		} else {
			return result, nil
		}
	}

	s.mu.Lock()
	if call := s.inflight[hexCode]; call != nil {
		s.mu.Unlock()
		select {
		case <-ctx.Done():
			return Result{}, ctx.Err()
		case <-call.done:
			return call.result, call.err
		}
	}
	call := &lookupCall{done: make(chan struct{})}
	s.inflight[hexCode] = call
	s.mu.Unlock()

	call.result, call.err = s.fetch(ctx, hexCode)
	if call.err != nil && stale != nil {
		call.result, call.err = *stale, nil
	}
	close(call.done)
	s.mu.Lock()
	delete(s.inflight, hexCode)
	s.mu.Unlock()
	return call.result, call.err
}

func (s *Service) LookupRoute(ctx context.Context, callsign string) (RouteResult, error) {
	callsign = strings.ToUpper(strings.TrimSpace(callsign))
	if callsign == "" || len(callsign) > 12 || strings.IndexFunc(callsign, func(r rune) bool {
		return !((r >= '0' && r <= '9') || (r >= 'A' && r <= 'Z'))
	}) >= 0 {
		return RouteResult{}, fmt.Errorf("invalid callsign")
	}

	cacheKey := "route:" + callsign
	entry, cached, err := s.cache.GetMetadataCache(provider, cacheKey)
	if err != nil {
		return RouteResult{}, fmt.Errorf("read adsbdb route cache: %w", err)
	}
	now := s.now().UTC()
	var stale *RouteResult
	if cached {
		var result RouteResult
		if err := json.Unmarshal(entry.Payload, &result); err != nil {
			return RouteResult{}, fmt.Errorf("decode adsbdb route cache: %w", err)
		}
		result.FetchedAt, result.ExpiresAt = entry.FetchedAt, entry.ExpiresAt
		result.Source, result.CacheStatus = "adsbdb", "hit"
		if entry.ExpiresAt.After(now) {
			return result, nil
		}
		result.CacheStatus, result.Stale = "stale", true
		stale = &result
	}

	result, err := s.fetchRoute(ctx, callsign)
	if err != nil && stale != nil {
		return *stale, nil
	}
	return result, err
}

func (s *Service) fetchRoute(ctx context.Context, callsign string) (RouteResult, error) {
	requestCtx, cancel := context.WithTimeout(ctx, s.requestTimeout)
	defer cancel()
	request, err := http.NewRequestWithContext(
		requestCtx, http.MethodGet,
		s.baseURL+"/v0/callsign/"+url.PathEscape(strings.ToLower(callsign)), nil,
	)
	if err != nil {
		return RouteResult{}, fmt.Errorf("create adsbdb route request: %w", err)
	}
	request.Header.Set("Accept", "application/json")
	request.Header.Set("User-Agent", "squawk/1.0")
	response, err := s.client.Do(request)
	if err != nil {
		return RouteResult{}, fmt.Errorf("query adsbdb route: %w", err)
	}
	defer response.Body.Close()

	now := s.now().UTC()
	switch response.StatusCode {
	case http.StatusOK:
		var envelope struct {
			Response struct {
				Route *Route `json:"flightroute"`
			} `json:"response"`
		}
		if err := json.NewDecoder(response.Body).Decode(&envelope); err != nil {
			return RouteResult{}, fmt.Errorf("decode adsbdb route response: %w", err)
		}
		if envelope.Response.Route == nil {
			return RouteResult{}, errors.New("adsbdb response omitted flight route")
		}
		result := RouteResult{
			Found: true, Route: envelope.Response.Route, Source: "adsbdb",
			FetchedAt: now, ExpiresAt: now.Add(s.routeTTL), CacheStatus: "miss",
		}
		if err := s.cacheRoute(callsign, result); err != nil {
			return RouteResult{}, err
		}
		return result, nil
	case http.StatusNotFound:
		result := RouteResult{
			Found: false, Source: "adsbdb", FetchedAt: now,
			ExpiresAt: now.Add(s.negativeTTL), CacheStatus: "negative-miss",
		}
		if err := s.cacheRoute(callsign, result); err != nil {
			return RouteResult{}, err
		}
		return result, nil
	default:
		return RouteResult{}, fmt.Errorf("adsbdb returned HTTP %d", response.StatusCode)
	}
}

func (s *Service) cacheRoute(callsign string, result RouteResult) error {
	payload, err := json.Marshal(result)
	if err != nil {
		return fmt.Errorf("encode adsbdb route cache: %w", err)
	}
	if err := s.cache.PutMetadataCache(provider, "route:"+callsign, store.MetadataCacheEntry{
		Payload: payload, FetchedAt: result.FetchedAt, ExpiresAt: result.ExpiresAt,
	}); err != nil {
		return fmt.Errorf("write adsbdb route cache: %w", err)
	}
	return nil
}

func (s *Service) fetch(ctx context.Context, hexCode string) (Result, error) {
	requestCtx, cancel := context.WithTimeout(ctx, s.requestTimeout)
	defer cancel()
	request, err := http.NewRequestWithContext(
		requestCtx,
		http.MethodGet,
		s.baseURL+"/v0/aircraft/"+url.PathEscape(strings.ToLower(hexCode)),
		nil,
	)
	if err != nil {
		return Result{}, fmt.Errorf("create adsbdb request: %w", err)
	}
	request.Header.Set("Accept", "application/json")
	request.Header.Set("User-Agent", "squawk/1.0")

	response, err := s.client.Do(request)
	if err != nil {
		return Result{}, fmt.Errorf("query adsbdb: %w", err)
	}
	defer response.Body.Close()

	now := s.now().UTC()
	switch response.StatusCode {
	case http.StatusOK:
		var envelope struct {
			Response struct {
				Aircraft *Aircraft `json:"aircraft"`
			} `json:"response"`
		}
		if err := json.NewDecoder(response.Body).Decode(&envelope); err != nil {
			return Result{}, fmt.Errorf("decode adsbdb response: %w", err)
		}
		if envelope.Response.Aircraft == nil {
			return Result{}, errors.New("adsbdb response omitted aircraft")
		}
		result := Result{
			Found: true, Aircraft: envelope.Response.Aircraft, Source: "adsbdb",
			FetchedAt: now, ExpiresAt: now.Add(s.positiveTTL), CacheStatus: "miss",
		}
		if err := s.cacheResult(hexCode, result); err != nil {
			return Result{}, err
		}
		return result, nil
	case http.StatusNotFound:
		result := Result{
			Found: false, Source: "adsbdb", FetchedAt: now,
			ExpiresAt: now.Add(s.negativeTTL), CacheStatus: "negative-miss",
		}
		if err := s.cacheResult(hexCode, result); err != nil {
			return Result{}, err
		}
		return result, nil
	default:
		return Result{}, fmt.Errorf("adsbdb returned HTTP %d", response.StatusCode)
	}
}

func (s *Service) cacheResult(hexCode string, result Result) error {
	payload, err := json.Marshal(result)
	if err != nil {
		return fmt.Errorf("encode adsbdb cache: %w", err)
	}
	if err := s.cache.PutMetadataCache(provider, hexCode, store.MetadataCacheEntry{
		Payload: payload, FetchedAt: result.FetchedAt, ExpiresAt: result.ExpiresAt,
	}); err != nil {
		return fmt.Errorf("write adsbdb cache: %w", err)
	}
	return nil
}

func decodeResult(payload []byte) (Result, error) {
	var result Result
	if err := json.Unmarshal(payload, &result); err != nil {
		return Result{}, err
	}
	return result, nil
}
