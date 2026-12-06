import { setTimeout as delay } from "node:timers/promises";
import { readStationFiles } from "./station-files.ts";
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

const ports = readStationFiles().filter(
  ({ kind, provider }) => kind === "tide" && provider === "chs",
);
const stations = (await get("stations?time-series-code=wlp")) as IwlsStation[];
if (!stations.length) throw new Error("IWLS returned no tide stations");
const byCode = new Map(stations.map((station) => [station.code, station]));
const codes: Readonly<Record<string, string>> = chsCodes.stations;

const now = new Date();
const start = new Date(now.getTime() - HOUR_MS);
const query = new URLSearchParams({
  "time-series-code": "wlo",
  from: start.toISOString(),
  to: now.toISOString(),
  resolution: "FIFTEEN_MINUTES",
});
const results: Record<string, boolean> = {};
for (const {
  sources: [id],
} of ports) {
  const code = id === undefined ? undefined : codes[id];
  if (!id || !code)
    throw new Error(`${id}: curated CHS tide port lacks a public code`);
  const match = byCode.get(code);
  if (!match || !match.id || !Array.isArray(match.timeSeries)) {
    throw new Error(`${id}: IWLS tide port could not be resolved`);
  }
  // IWLS allows three requests per second and thirty per minute.
  if (
    match.operating === false ||
    !match.timeSeries.some(({ code }) => code === "wlo")
  ) {
    results[id] = false;
    continue;
  }
  await delay(500);
  const readings = await get(
    `stations/${encodeURIComponent(match.id)}/data?${query}`,
  );
  results[id] = readings.some((row) => {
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
