export type Aircraft = {
  hex: string
  callsign?: string
  category?: number
  squawk?: string
  latitude?: number
  longitude?: number
  altitude?: number
  speed?: number
  heading?: number
  vertical_rate?: number
  geometric_altitude?: number
  selected_altitude_mcp?: number
  selected_altitude_fms?: number
  selected_heading?: number
  target_altitude_source?: string
  qnh_hpa?: number
  nav_modes?: string[]
  emergency?: string
  adsb_version?: number
  nacp?: number
  nic_baro?: number
  sil?: number
  gva?: number
  sda?: number
  position_source?: string
  rssi?: number
  on_ground: boolean
  seen_at: string
  position_seen_at?: string
  messages?: number
}

export type AppConfig = {
  receiver_lat: number
  receiver_lon: number
  max_range_km: number
  max_database_bytes: number
  stale_after_seconds: number
  metadata_sources?: string[]
}

export type AircraftMetadata = {
  type?: string
  icao_type?: string
  manufacturer?: string
  mode_s: string
  registration?: string
  registered_owner_country_iso_name?: string
  registered_owner_country_name?: string
  registered_owner_operator_flag_code?: string
  registered_owner?: string
  url_photo?: string
  url_photo_thumbnail?: string
}

export type AircraftMetadataResult = {
  found: boolean
  aircraft?: AircraftMetadata
  source: string
  fetched_at: string
  expires_at?: string
  cache_status: string
  stale?: boolean
}

export type FlightAirport = {
  country_name?: string
  iata_code?: string
  icao_code?: string
  municipality?: string
  name?: string
}

export type FlightRoute = {
  callsign: string
  callsign_icao?: string
  callsign_iata?: string
  airline?: {
    name?: string
    icao?: string
    iata?: string
    country?: string
  }
  origin?: FlightAirport
  destination?: FlightAirport
}

export type FlightRouteResult = {
  found: boolean
  route?: FlightRoute
  source: string
  fetched_at: string
  expires_at?: string
  cache_status: string
  stale?: boolean
}

export type FeedStatus = {
  connected: boolean
  healthy: boolean
  last_frame_at?: string
  frames: number
  mode_s_frames: number
}

export type CoverageSector = {
  bearing_degrees: number
  distance_km: number
  rssi: number
  samples: number
}

export type ReceiverResponse = {
  latitude: number
  longitude: number
  host: string
  port: string
  max_range_km: number
  max_distance_km: number
  messages: number
  frames: number
  feed: FeedStatus
  coverage: CoverageSector[]
  positioned_tracks: number
  tracks: number
}

export type StorageStats = {
  database_bytes: number
  live_bytes: number
  max_database_bytes: number
  observations: number
  average_observation_bytes: number
  observations_per_hour: number
  estimated_retention_bytes: number
  estimated_hours_at_size_limit: number
  oldest_observation?: string
  newest_observation?: string
}

export type StorageResponse = {
  estimate_hours: number
  oldest?: string
  newest?: string
  stats: StorageStats
}

export type HistoryPoint = Aircraft
