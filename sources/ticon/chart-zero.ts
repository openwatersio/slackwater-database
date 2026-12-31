import { readFileSync } from "node:fs";
import type { Datums } from "@slackwater/datums";

export interface ChartZeroDecision {
  /** Whether the record uses the zéro hydrographique as chart datum. */
  chart_zero: boolean;
  /** The gauge's site in the RAM. */
  site?: string;
  /** Mean level above the ZH in the RAM, in metres. */
  mean_level?: number;
  /** Lowest astronomical tide above the ZH in the RAM, in metres. */
  lowest_tide?: number;
  /** The record's MSL minus the RAM's mean level. */
  msl_difference?: number;
  /** Elevation of the ZH in the national height system. */
  zero_elevation?: number;
  elevation_datum?: string;
  /** Why the record stays on LAT. */
  reason?: string;
}

export const chartZeros: Record<string, ChartZeroDecision> = JSON.parse(
  readFileSync(new URL("chart-zero.json", import.meta.url), "utf8"),
).stations;

/**
 * Chart datum for a TICON record. A French gauge confirmed in chart-zero.json
 * measures from the zéro hydrographique, so its CD is the gauge zero. Every
 * other record has no CD and keeps its country's datum.
 */
export function withChartZero(
  id: string,
  frame: string | undefined,
  { CD: _, ...datums }: Datums,
): { datums: Datums; chart_datum?: "CD" } {
  return chartZeros[id]?.chart_zero && frame === "gauge"
    ? { datums: { ...datums, CD: 0 }, chart_datum: "CD" }
    : { datums };
}
