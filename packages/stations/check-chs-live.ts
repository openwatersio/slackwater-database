import { setTimeout as delay } from "node:timers/promises";
import { readStationFiles } from "./station-files.ts";
import tideStations from "../../sources/chs/stations.json" with { type: "json" };
import chsCodes from "../../metadata/chs-station-codes.json" with { type: "json" };

const BASE = "https://api-iwls.dfo-mpo.gc.ca/api/v1";
const HOUR_MS = 3_600_000;
interface IwlsStation {
  id: string;
  code: string;
  operating?: boolean;
  timeSeries?: { code: string }[];
}

async function get(path: string): Promise<unknown[]> {
  const response = await fetch(`${BASE}/${path}`, {
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`IWLS returned HTTP ${response.status}`);
  const rows: unknown = await response.json();
  if (!Array.isArray(rows)) throw new Error("IWLS response is not an array");
  return rows;
}

const codes: Readonly<Record<string, string>> = chsCodes.stations;
const tideIds = [
  ...tideStations.map(({ id }) => id),
  ...readStationFiles().flatMap(({ kind, provider, sources: [id] }) =>
    kind === "tide" && provider === "chs" && id ? [id] : [],
  ),
];
const tideCodes = new Set(
  tideIds.map((id) => {
    const code = codes[id];
    if (!code) throw new Error(`${id}: CHS tide record lacks a public code`);
    return code;
  }),
);
const stations = (await get("stations?time-series-code=wlo")) as IwlsStation[];
const candidates = stations.filter(
  (station) =>
    tideCodes.has(station.code) &&
    station.operating === true &&
    station.timeSeries?.some(({ code }) => code === "wlo"),
);
if (
  !candidates.length ||
  new Set(candidates.map(({ code }) => code)).size !== candidates.length
)
  throw new Error(
    "IWLS returned no eligible gauges or duplicate station codes",
  );
console.error(
  `Checking recent observations from ${candidates.length} CHS tide gauges`,
);

const now = new Date();
const start = new Date(now.getTime() - HOUR_MS);
const query = new URLSearchParams({
  "time-series-code": "wlo",
  from: start.toISOString(),
  to: now.toISOString(),
  resolution: "FIFTEEN_MINUTES",
});
const results: Record<string, boolean> = {};
for (const station of candidates) {
  if (!station.id) throw new Error(`${station.code}: missing IWLS identifier`);
  // IWLS allows thirty requests per minute.
  await delay(2_100);
  const readings = await get(
    `stations/${encodeURIComponent(station.id)}/data?${query}`,
  );
  results[station.code] = readings.some((row) => {
    if (!row || typeof row !== "object") return false;
    const { eventDate, qcFlagCode, value } = row as Record<string, unknown>;
    const time = typeof eventDate === "string" ? Date.parse(eventDate) : NaN;
    return (
      (qcFlagCode === "1" || qcFlagCode === "2") &&
      typeof value === "number" &&
      Number.isFinite(value) &&
      time >= start.getTime() &&
      time <= now.getTime()
    );
  });
}

console.log(
  JSON.stringify(
    {
      checked_at: now.toISOString(),
      ports: Object.fromEntries(
        Object.entries(results).sort(([a], [b]) => a.localeCompare(b, "en")),
      ),
    },
    null,
    2,
  ),
);
