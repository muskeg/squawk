# Squawk Implementation Plan

## Development state — 2026-12-06

Squawk is a working live and historical ADS-B map. The current implementation has:

- a corrected Beast/Mode-S ingestion and aircraft tracking path;
- persistent historical snapshots with size-based retention;
- live SSE updates and timestamp-based historical queries;
- an operational map UI with a smooth timeline, track rendering, themes, palettes, and aircraft labels;
- a captured real-feed fixture covering the frame types currently observed from the receiver.

The primary remaining product gap is exact aircraft/flight metadata. ADS-B supplies a broad emitter category and operational state, but not registration, manufacturer, model, or route. Those fields require a metadata provider.

## Goal

Build a responsive live and historical aircraft map backed by a persistent ADS-B ingestion service.

The application has two runtime components:

- **Backend:** consume a 1090 MHz Beast feed, decode ADS-B/Mode-S frames, track aircraft, persist observations, and serve a JSON/SSE API.
- **Frontend:** display aircraft and flight history on a responsive Leaflet map with live metadata details.
- **Retention model:** keep history until `MAX_DATABASE_GB` is reached, then remove the oldest observations.

## Architecture

```text
BEAST receiver :30005
        |
        v
Go Beast ingestion
        |
        +--> In-memory aircraft tracker
        |
        +--> SQLite observations
        |
        v
Go HTTP API
        |
        v
React + Leaflet frontend
```

## Completed

### Repository and configuration

- Created the initial Go module and application entry point.
- Added a default `.env.example` and ignored the local `.env`.
- Added Docker Compose and example Kubernetes manifests.
- Added the repository-wide no-commit/no-push agent instructions in [AGENTS.md](AGENTS.md).
- Added a basic README for local development and deployment.

### Beast ingestion

- Added TCP reconnect handling for `BEAST_HOST:BEAST_PORT`.
- Added fragmentation-safe Beast type 1/2/3 frame parsing, including Beast `0x1a` byte unescaping and truncated-frame handling.
- Added Mode-S parity validation before frames reach the aircraft tracker.
- Added DF17/DF18 filtering and ICAO extraction.
- Added corrected callsign, emitter category, barometric altitude, geometric altitude, velocity, heading, vertical rate, ground state, squawk, and emergency decoding.
- Corrected ADS-B ME bit offsets against a captured live feed.
- Added Type 29 Target State and Status decoding:
  - MCP/FCU selected altitude
  - FMS selected altitude
  - selected heading
  - QNH
  - navigation mode indicators
- Added Type 31 operational status decoding for ADS-B version and available accuracy fields.
- Added feed connection, frame-count, Mode-S-count, and feed-health state.

### CPR position decoding

- Implemented airborne and surface even/odd global CPR decoding with positive-zone modulo handling for western and southern coordinates.
- Added receiver-reference/local decoding for isolated frames, preferring paired global positions when both agree.
- Added continuity and stale-pair checks before a position is published.
- Known even/odd ADS-B test vectors are covered by unit tests.
- Added regression vectors for Montreal, the southern hemisphere, and known European frames.
- Aircraft positions are paired per ICAO address.
- CPR storage pairing is limited to recent frames to reduce stale-pair ambiguity.
- Added impossible-jump protection before publishing local or global positions.

### Persistence

- Added SQLite storage for:
  - ICAO address
  - callsign
  - latitude and longitude
  - altitude and flight data
  - selected navigation fields
  - receive time
  - raw frame
- Added full extended aircraft and target-navigation state for historical detail.
- Added indexes for aircraft/time history queries.
- Added one-second canonical snapshot throttling to avoid persisting every Mode-S frame.
- Added `MAX_DATABASE_GB` as the sole retention policy.
- The size ceiling deletes oldest observations and uses incremental SQLite vacuuming.
- Added schema migration tracking and explicit column migrations for older databases.
- Added a history API with time-range and result limits.
- Added an all-aircraft "state at timestamp" query for historical replay.
- Added storage growth statistics and retention-size estimates.

### HTTP API

- `/health` for process health and Beast-feed status.
- `/api/config` for receiver/display and metadata configuration.
- `/api/aircraft` for current aircraft snapshots.
- `/api/aircraft/{hex}` for stored flight history.
- `/api/aircraft?at=...` for the retained aircraft state at a historical instant.
- `/api/events` for server-sent live snapshots.
- `/api/storage` for bounds, database size, growth rate, and retention estimates.
- CORS support for local development.

### Frontend

- Added a responsive React and Leaflet application.
- Added live aircraft markers and clickable details.
- Added callsign, ICAO, altitude, speed, heading, vertical rate, squawk, selected altitude, selected heading, QNH, navigation modes, and emergency fields.
- Added heading-oriented aircraft symbols selected from the transmitted ADS-B emitter category.
- Added persistent Midnight, Monochrome, and Standard basemaps. Midnight is the default.
- Added matching reference-label layers for Esri light/dark canvas basemaps; place and road labels remain available in the monochrome themes.
- Basemap changes apply immediately without refreshing the page.
- Added persistent Radar, Aurora, and Signal aircraft palettes with stable per-ICAO colors.
- Unified each aircraft marker and flight path color, with a menu toggle for showing every displayed aircraft trail.
- Added an optional persistent aircraft-ID label toggle; callsign is preferred with ICAO used as fallback.
- Distinguished "not broadcast" metadata from measured/decoded values.
- Moved storage-capacity metrics into the application settings sheet.
- The settings sheet replaces or obscures the aircraft detail rail rather than stacking overlapping panels.
- Added stored flight-history paths.
- Added track segmentation for implausible jumps and long reception gaps.
- Added restrained track smoothing with centripetal splines, rounded joins, and dashed inferred bridges across reception gaps.
- Added SSE-backed live updates with reconnect/error status.
- Added a compact timeline modeled as an operational ruler:
  - date/range popover
  - 1/3/6/12/24-hour presets
  - explicit start/end date-times
  - fixed live/historical cursor with exact-time badges, timestamp-positioned moving ticks, inertial flicking, and unrestricted retained-history panning
  - draggable, touch-pannable, wheel/pinch/button-zoomable tick ruler and smooth scrubbing
  - click/keyboard seeking and zoom anchored to the pointer or pinch center
  - `requestAnimationFrame` playback
  - independent historical-query throttling
  - play/pause, stepping, speed, and return-to-live controls
- Synchronized historical marker state, details, and trails.
- Added fit-to-aircraft and re-center-on-receiver controls.
- Added measured observations/hour and estimated retained-days metrics for the configured database cap.
- Added a mobile detail panel layout.
- Added receiver-centered default map display using `RECEIVER_LAT`, `RECEIVER_LON`, and `MAX_RANGE_KM`.
- Added a dashed range circle to visualize the default display area.

### Verification

- Added Go tests for decoder identity, Beast framing, Store history, Type 29 metadata, and known CPR vectors.
- Added tests for Beast escaping, Mode-S parity, altitude/velocity bitfields, western/southern CPR, bounded history, historical snapshot queries, storage estimates, and pruning.
- Added a raw live-feed capture at [internal/adsb/testdata/beast/live-capture.bin](internal/adsb/testdata/beast/live-capture.bin).
- Added a capture manifest at [internal/adsb/testdata/beast/live-capture.json](internal/adsb/testdata/beast/live-capture.json).
- The capture contains 615 parsed Beast frames:
  - 250 Mode-S long frames
  - 232 CRC-valid ADS-B frames
  - identity type 4
  - airborne position type 11
  - velocity type 19
  - aircraft status type 28
  - target state type 29
  - operational status type 31
- Added a full-capture integration test that merges `C0618C` into `POE110`, A3, with position and motion fields.
- Verified basemap switching in-browser without a page reload.
- Verified settings-panel behavior and bounded timeline layout in-browser.
- Confirmed the backend and frontend build in the local environment.
- `go test ./...`, `go vet ./...`, and `npm --prefix frontend run build` pass at the documented state.
- Confirmed Docker Compose loads the `.env` file.

## Remaining work

### High priority

- Add longer representative captures from multiple aircraft and receiver conditions.
- Add known decoded vectors for TC1-4 category variants, all TC19 subtypes, TC28 squawk/emergency states, TC29 V1/V2, and TC31 accuracy fields.
- Tune plausibility thresholds using captured live traffic instead of synthetic assumptions.
- Add batch writes if the configured feed/database combination requires lower SQLite pressure.
- Make the snapshot cadence configurable independently of stale handling.
- Add structured decode/drop/error counters beyond the current feed and frame counts.

### Data quality

- Validate less common velocity and altitude encodings with independently known aircraft data.
- Verify Type 29 V1 and V2 vectors beyond synthetic tests.
- Verify Type 31 operational accuracy fields.
- Add source timestamps to metadata fields so stale values are not presented as live.
- Add confidence/validity indicators for partially decoded fields.

### Metadata providers

- Define a provider interface for external metadata.
- Add optional local aircraft database support.
- Use ICAO address metadata from the provider to override the broad ADS-B category with exact registration, manufacturer, model, type designator, and operator when available.
- Add optional external aircraft lookup.
- Add optional flight/route lookup.
- Add explicit source, age, and cache fields to API responses.
- Never represent external metadata or ADS-B automation fields as guaranteed aircraft configuration.
- Define a local SQLite/CSV provider format and refresh workflow that works offline.

### Frontend

- Persist the user's map position and zoom.
- Improve large-aircraft performance with clustering or canvas rendering.
- Add aircraft filtering and search.
- Refine connection/error/offline indicators for long-lived proxy failures.
- Add responsive detail cards and improve keyboard/accessibility behavior.
- Add unit preferences for feet/meters and knots/km/h.
- Add automated frontend tests for timeline playback, range selection, basemap switching, and track segmentation.
- Consider WebGL/canvas rendering or clustering based on measured large-aircraft performance.

### Persistence

- Add configurable PostgreSQL support.
- Define indexes and retention for high-volume histories.
- Add a cleanup/maintenance endpoint or scheduled job.
- Add database health metrics.
- Add bounded background history fetching so "show all paths" remains responsive for dense retention windows.

### Deployment

- Add a published container image workflow.
- Add a production Nginx or reverse-proxy configuration.
- Add Helm or a complete Kubernetes overlay with ConfigMap/Secret support.
- Add persistent volume sizing and backup instructions.
- Add resource requests/limits and pod disruption settings.
- Add health, readiness, and feed-liveness monitoring.
- Add TLS examples for local/network deployment.
- Integrate Kubernetes environment variables with an appropriate ConfigMap and Secret strategy.

### Security and operations

- Restrict Beast ingress to the expected network.
- Review public exposure and CORS policy.
- Add rate limits or API authentication for externally exposed deployments.
- Add container image vulnerability scanning.
- Add backups and recovery procedures for SQLite and PostgreSQL.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `BEAST_HOST` | `rajio.home.muskegg.com` in code; `readasb.local` in `.env.example` | Beast TCP host |
| `BEAST_PORT` | `30005` | Beast TCP port |
| `HTTP_PORT` | `8081` | Backend listen port |
| `DATA_DIR` | `/data` | Persistent data directory |
| `DATABASE_PATH` | `${DATA_DIR}/squawk.db` | Optional SQLite path override |
| `MAX_DATABASE_GB` | `10` | Database live-data ceiling; oldest rows are deleted first |
| `STALE_AFTER_SECONDS` | `120` | Live aircraft stale threshold |
| `RECEIVER_LAT` | `45.5017` | Default map center latitude |
| `RECEIVER_LON` | `-73.5673` | Default map center longitude |
| `MAX_RANGE_KM` | `800` | Default map range radius |

`RECEIVER_LAT` and `RECEIVER_LON` provide the local reference for isolated CPR frames and the default map center. Paired global CPR remains independent of receiver location. `MAX_RANGE_KM` controls the display circle and is not a hard tracking filter.
