# Squawk

Squawk turns a dump1090-compatible ADS-B feed into a live aircraft map, with a timeline for exploring recorded flights. It runs as a small Go service with a React map, and keeps its history in SQLite.

![Live aircraft map with flight trails and aircraft details](docs/screenshots/live-map.png)

Select an aircraft to see its track and broadcast details. Aircraft colors are stable per ICAO in the selected palette, while a separate signal dot and the legend indicate the latest Beast RSSI. The same aircraft colors and signal dots appear in animation exports. The home marker shows receiver totals, its maximum distance across retained history, and an empirical directional coverage footprint collected since the service started. The timeline lets you scrub or play back retained history; optional registry and route details come from [adsbdb](https://www.adsbdb.com/).

Dashed curves connect track segments across reception gaps; they are visual estimates, not the aircraft's actual path during the gap.

<img src="docs/screenshots/aircraft-details.png" alt="Aircraft details, including route and broadcast data" width="280">

## Run Squawk

You’ll need Docker Compose and access to a dump1090-compatible Beast TCP feed.

```bash
cp .env.example .env
docker compose up --build
```

Set `BEAST_HOST` and `BEAST_PORT` in `.env` to your receiver, then open <http://localhost:8080>.

## Dedicated displays

- <http://localhost:8080/tiny> is a 320x240 Montréal map with aircraft markers only. Use `width` and `height`
  query parameters for a native PNG size, for example `?width=160&height=120`. Use `marker_size` to set the
  chevron size in pixels, for example `?width=160&height=120&marker_size=8`.
- <http://localhost:8080/portrait> is a fixed 1440x2560 map centered on Montréal–Trudeau airport (CYUL), with aircraft markers only.

The `/display/tiny` and `/display/portrait` paths are also available. Their static maps use
[OpenStreetMap data](https://www.openstreetmap.org/copyright), projected in Web Mercator.

### Display implementation ownership

- `/tiny` and `/display/tiny` are server-generated PNG responses in `internal/server/display.go`.
- `/portrait` and `/display/portrait` are React views in `frontend/src/PortraitPage.tsx`.

## Settings

Defaults live in [`.env.example`](.env.example). These are the settings most installations need:

| Variable | Purpose | Default |
| --- | --- | --- |
| `BEAST_HOST` / `BEAST_PORT` | Beast feed address | `readasb.local:30005` |
| `HTTP_PORT` | API port inside the container | `8081` |
| `DATA_DIR` | Directory for persistent data | `/data` |
| `DATABASE_PATH` | Optional database file path | `$DATA_DIR/squawk.db` |
| `MAX_DATABASE_GB` | History size limit; oldest observations are pruned at the limit | `10` |
| `STALE_AFTER_SECONDS` | How long aircraft and their last positions remain visible without corresponding updates | `120` |
| `RECEIVER_LAT` / `RECEIVER_LON` | Initial map center | `45.5017`, `-73.5673` |
| `MAX_RANGE_KM` | Range circle and initial map scale; not a reception limit | `800` |
| `ADSBDB_BASE_URL` | Metadata API endpoint | `https://api.adsbdb.com` |
| `ADSBDB_CACHE_TTL_HOURS` | Cache lifetime for known aircraft | `720` |
| `ADSBDB_NEGATIVE_CACHE_TTL_HOURS` | Cache lifetime for unknown aircraft | `24` |
| `ADSBDB_ROUTE_CACHE_TTL_HOURS` | Cache lifetime for routes | `6` |

## Under the hood

```mermaid
flowchart LR
    R[1090 MHz receiver<br/>Beast TCP feed] --> I[Go ingestion<br/>framing + Mode-S decode]
    I --> T[In-memory aircraft tracker]
    I -->|one-second snapshots| D[(SQLite)]
    T --> A[HTTP JSON + SSE API]
    D --> A
    M[adsbdb API] -. cached registry + route .-> D
    A --> F[React + Leaflet UI]
```

The backend decodes the feed and combines messages for each ICAO address. It saves periodic snapshots to SQLite and prunes the oldest history when the configured size limit is reached. Position jumps inconsistent with the observed elapsed time are rejected; repeated rejected positions are held until the old position expires. `MAX_RANGE_KM` only controls display scale. The coverage footprint resets when the service restarts. Surface positions use a nearby receiver or aircraft position as their CPR reference. Metadata lookups are cached too, so previously fetched details can still be shown if adsbdb is unavailable.

On the first start after this update, existing observation timestamps are normalized for accurate playback; large databases may take longer to open. Earlier snapshots do not contain separate position timestamps, so their position age cannot be reconstructed.

ADS-B only includes fields an aircraft transmits; it does not reveal full cockpit or flight-management settings. Squawk marks unavailable data rather than filling it in.

## Develop locally

Run the backend:

```bash
go run ./cmd/squawk-server
```

In another terminal, start the frontend:

```bash
cd frontend
npm install
npm run dev
```

The Vite app is at <http://localhost:5173> and proxies API requests to `http://localhost:8081`.

Run the checks:

```bash
go test ./...
go vet ./...
npm --prefix frontend test
npm --prefix frontend run build
```

## Deploy

- Docker Compose builds the app and stores its database in the `squawk-data` volume.
- Kubernetes manifests are in [`deploy/kubernetes/`](deploy/kubernetes/). The GitHub Actions workflow runs tests on pull requests, publishes `ghcr.io/muskeg/squawk` on pushes to `main`, and pins the Kubernetes Deployment to the published commit image so Argo CD rolls it out.
- The Argo CD registration and ingress are managed in the `muskeg/homelab-apps` repository.
