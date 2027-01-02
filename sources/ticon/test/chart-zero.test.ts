import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { createTidePredictor } from "@slackwater/engine";
import { DATA_DIR, load, normalize } from "@slackwater/stations";
import { chartZeros, withChartZero } from "../chart-zero.ts";

const LA_PALLICE = "la_rochelle_la_pallice-34-fra-refmar";
const decisions = Object.entries(chartZeros);

describe("zéro hydrographique", () => {
  test("sets the gauge zero as CD and leaves the other datums alone", () => {
    expect(withChartZero(LA_PALLICE, "gauge", { MSL: 3.9, LAT: 0.2 })).toEqual({
      datums: { MSL: 3.9, LAT: 0.2, CD: 0 },
      chart_datum: "CD",
    });
  });

  test.each([
    ["a held record", "mimizan-6144-fra-refmar", "gauge"],
    ["a record with no decision", "newlyn-new-gbr-bodc", "gauge"],
    ["a record without a gauge zero", LA_PALLICE, "constituent"],
  ])("gives no CD to %s, and drops a stale one", (_, id, frame) => {
    expect(withChartZero(id, frame, { MSL: 2, LAT: 0.1, CD: 0 })).toEqual({
      datums: { MSL: 2, LAT: 0.1 },
    });
  });

  test("states a reason for every record it holds back", () => {
    for (const [id, decision] of decisions)
      expect(Boolean(decision.reason), id).toBe(!decision.chart_zero);
  });

  test("covers every REFMAR record", async () => {
    const files = await readdir(join(DATA_DIR, "ticon"));
    const records = files
      .filter((name) => name.endsWith("-fra-refmar.json"))
      .map((name) => name.replace(".json", ""));
    expect(Object.keys(chartZeros).sort()).toEqual(records.sort());
  });

  test("keeps the mean level evidence in step with the stored records", async () => {
    for (const [id, { mean_level, msl_difference }] of decisions) {
      const { datum_frame, datums } = await load("ticon", id);
      if (datum_frame !== "gauge" || mean_level === undefined) continue;
      expect(msl_difference, id).toBeCloseTo(datums["MSL"]! - mean_level, 6);
    }
  });

  test("every stored record follows its decision, before and after an import", async () => {
    for (const [id, { chart_zero }] of decisions) {
      const station = await load("ticon", id);
      expect(station.chart_datum, id).toBe(chart_zero ? "CD" : "LAT");
      expect(station.datums["CD"], id).toBe(chart_zero ? 0 : undefined);
      expect(Number.isFinite(station.datums["LAT"]), id).toBe(true);
      const { chart_datum: _, ...cached } = station;
      const imported = normalize({
        ...cached,
        ...withChartZero(id, station.datum_frame, station.datums),
      });
      expect(imported.chart_datum, id).toBe(station.chart_datum);
      expect(imported.datums, id).toEqual(station.datums);
    }
  });

  test("predicts heights above the chart zero", async () => {
    const { harmonic_constituents, datums, chart_datum } = await load(
      "ticon",
      LA_PALLICE,
    );
    const offset = datums["MSL"]! - datums[chart_datum!]!;
    const heights = (offset: number) =>
      createTidePredictor(harmonic_constituents, { offset })
        .getExtremesPrediction({
          start: new Date("2026-01-01T00:00:00Z"),
          end: new Date("2026-02-01T00:00:00Z"),
        })
        .map(({ level }) => level);
    const chart = heights(offset);
    const lat = heights(datums["MSL"]! - datums["LAT"]!);
    expect(chart.length).toBeGreaterThan(100);
    chart.forEach((level, i) =>
      expect(level - lat[i]!).toBeCloseTo(datums["LAT"]!, 6),
    );
  });
});
