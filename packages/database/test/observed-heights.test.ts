import { readFile } from "node:fs/promises";
import { createTidePredictor } from "@slackwater/engine";
import { loadStations } from "@slackwater/database";
import { beforeAll, expect, test } from "vitest";

let db: Awaited<ReturnType<typeof loadStations>>;
beforeAll(async () => {
  db = await loadStations(process.env["SLACKWATER_TCDB"]);
});

// Weekly errors in metres from the published database. See fixtures/noaa-hourly.
const baseline = [
  {
    id: "8443970",
    start: "2025-01-01",
    count: 168,
    mae: 0.17016,
    rmse: 0.20855,
  },
  {
    id: "8443970",
    start: "2025-07-01",
    count: 168,
    mae: 0.11601,
    rmse: 0.12789,
  },
  {
    id: "8729840",
    start: "2025-01-01",
    count: 168,
    mae: 0.12714,
    rmse: 0.16424,
  },
  {
    id: "8729840",
    start: "2025-07-01",
    count: 168,
    mae: 0.18943,
    rmse: 0.19241,
  },
  {
    id: "9449880",
    start: "2025-01-01",
    count: 168,
    mae: 0.08239,
    rmse: 0.09466,
  },
  {
    id: "9449880",
    start: "2025-07-01",
    count: 168,
    mae: 0.06281,
    rmse: 0.07565,
  },
  {
    id: "9452210",
    start: "2025-01-01",
    count: 155,
    mae: 0.21094,
    rmse: 0.22351,
  },
  {
    id: "9452210",
    start: "2025-07-01",
    count: 168,
    mae: 0.14717,
    rmse: 0.15592,
  },
];

test.each(baseline)(
  "NOAA gauge $id, week of $start",
  async ({ id, start, count, mae, rmse }) => {
    const station = db.byId(`noaa/${id}`);
    if (!station || station.kind !== "tide" || station.type !== "reference")
      throw new Error(`Missing NOAA reference tide station ${id}`);
    expect(db.accepted.some((candidate) => candidate.id === station.id)).toBe(
      true,
    );
    const datums = station.datums;
    expect(station.chart_datum).toBe("MLLW");
    if (!Number.isFinite(datums["MSL"]) || !Number.isFinite(datums["MLLW"]))
      throw new Error(`${id} needs finite MSL and MLLW levels`);
    const latitude = station.node_corrections_latitude;
    const predictor = createTidePredictor(station.harmonic_constituents, {
      ...(station.constituent_definitions && {
        definitions: station.constituent_definitions,
      }),
      nodeCorrections: station.node_corrections,
      ...(latitude !== undefined ? { latitude } : {}),
      offset: datums["MSL"]! - datums["MLLW"]!,
    });
    const path = `./fixtures/noaa-hourly/${id}-${start.replaceAll("-", "")}.json`;
    const snapshot = JSON.parse(
      await readFile(new URL(path, import.meta.url), "utf8"),
    ) as {
      metadata: { id: string };
      data: { t: string; v: string; f: string }[];
    };
    expect(snapshot.metadata.id).toBe(id);
    expect(snapshot.data).toHaveLength(7 * 24);
    const errors: number[] = [];
    for (const [hour, row] of snapshot.data.entries()) {
      const time = new Date(
        Date.parse(start + "T00:00:00Z") + hour * 3_600_000,
      );
      expect(row.t).toBe(time.toISOString().slice(0, 16).replace("T", " "));
      if (row.f !== "0,0") continue;
      expect(row.v).toMatch(/^-?\d+(?:\.\d+)?$/);
      errors.push(
        predictor.getWaterLevelAtTime({ time }).level - Number(row.v),
      );
    }
    expect(errors).toHaveLength(count);
    const absolute =
      errors.reduce((sum, error) => sum + Math.abs(error), 0) / count;
    const squared = errors.reduce((sum, error) => sum + error ** 2, 0) / count;
    expect(absolute, "mean absolute error (m)").toBeLessThanOrEqual(mae + 0.01);
    expect(
      Math.sqrt(squared),
      "root mean square error (m)",
    ).toBeLessThanOrEqual(rmse + 0.01);
  },
);
