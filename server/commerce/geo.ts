/** Geography + ETA. ETA = prep_minutes + distance-based travel time. */
export const CITY_CENTERS: Record<string, { lat: number; lng: number; area: string }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946, area: "MG Road, Bengaluru" },
  Mumbai: { lat: 19.076, lng: 72.8777, area: "Bandra West, Mumbai" },
  Delhi: { lat: 28.6139, lng: 77.209, area: "Connaught Place, New Delhi" },
  Hyderabad: { lat: 17.385, lng: 78.4867, area: "Banjara Hills, Hyderabad" },
  Chennai: { lat: 13.0827, lng: 80.2707, area: "T. Nagar, Chennai" },
  Pune: { lat: 18.5204, lng: 73.8567, area: "Koregaon Park, Pune" },
};
export const CITIES = Object.keys(CITY_CENTERS);

export function normalizeCity(c: unknown): string {
  const s = String(c ?? "").trim().toLowerCase();
  const alias: Record<string, string> = { bangalore: "Bengaluru", bengaluru: "Bengaluru", bombay: "Mumbai", "new delhi": "Delhi", madras: "Chennai", poona: "Pune" };
  if (alias[s]) return alias[s];
  return CITIES.find((x) => x.toLowerCase() === s) || "Bengaluru";
}

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371;
  const toR = (d: number) => (d * Math.PI) / 180;
  const dLat = toR(b.lat - a.lat);
  const dLng = toR(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toR(a.lat)) * Math.cos(toR(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** City riding speed ~25 km/h (2.4 min/km) + 3 min pickup/handover. */
export const travelMinutes = (km: number) => Math.ceil(km * 2.4 + 3);
export const MAX_DELIVERY_KM = 15;

export function userPoint(u: { lat?: number | null; lng?: number | null; city: string }) {
  if (u.lat != null && u.lng != null) return { lat: Number(u.lat), lng: Number(u.lng) };
  const c = CITY_CENTERS[u.city] || CITY_CENTERS.Bengaluru;
  return { lat: c.lat, lng: c.lng };
}
