import { expect, test } from "vitest";
import { loadStations } from "@slackwater/database";
import { comparePredictions } from "./compare.ts";
import {
  getEnginePredictions,
  getSubordinatePredictions,
} from "./engine-predictions.ts";
import { parseXTideCSV, type TideEvent } from "./xtide.ts";

test("reads XTide quoted station names and empty fields without moving columns", () => {
  const events = parseXTideCSV(
    [
      "Location,Date,Time,Value,Event",
      '"Pier ""A"", East",2024-02-29,12:01 AM UTC,0.00 m,"Low Tide"',
      '"Pier ""A"", East",2024-02-29,6:30 AM UTC,,"Sunrise"',
      ',2024-02-29,12:02 PM UTC,-1.73 kt,"Max Ebb"',
      "",
    ].join("\r\n"),
  );
  expect(events).toEqual([
    { time: new Date("2024-02-29T00:01Z"), type: "low", height: 0, units: "m" },
    {
      time: new Date("2024-02-29T12:02Z"),
      type: "low",
      height: -1.73,
      units: "kt",
    },
  ]);
});

test("rejects malformed XTide extremes before comparing event coverage", () => {
  for (const row of [
    'Pier,2019-02-31,1:00 PM UTC,2.75 m,"High Tide"',
    'Pier,,1:00 PM UTC,2.75 m,"High Tide"',
    'Pier,2026-01-01,,2.75 m,"High Tide"',
    'Pier,2026-01-01,1:00 PM,2.75 m,"High Tide"',
    'Pier,2026-01-01,1:60 PM UTC,2.75 m,"High Tide"',
    'Pier,2026-01-01,1:00 PM UTC,,"High Tide"',
    'Pier,2026-01-01,1:00 PM UTC,x2.75 m,"High Tide"',
    'Pier,2026-01-01,1:00 PM UTC,2.75 m extra,"High Tide"',
    'Pier,2026-01-01,1:00 PM UTC,NaN kt,"Max Ebb"',
    `Pier,2026-01-01,1:00 PM UTC,${"9".repeat(400)} ft,"High Tide"`,
    '"Pier"A",2026-01-01,1:00 PM UTC,2.75 m,"High Tide"',
    'Pier,2026-01-01,1:00 PM UTC,2.75 m,,"High Tide"',
    "Pier,2026-01-01,1:00 PM UTC,2.75 m,",
  ]) {
    expect(() => parseXTideCSV(row), row).toThrow(/XTide/);
  }
});

test("reports signed height differences and the observed time range", () => {
  const expected: TideEvent = {
    time: new Date("2026-01-01T00:00:00Z"),
    type: "low",
    height: -1,
  };
  const actual = {
    ...expected,
    time: new Date("2026-01-01T00:04:00Z"),
    height: -1.25,
  };
  const result = comparePredictions([expected], [actual]);
  expect(result.timeDiffMinutes).toMatchObject({ min: 4, max: 4 });
  expect(result.heightDiffMeters).toMatchObject({ min: -0.25, max: -0.25 });
});

test("counts missing and extra high and low waters against event coverage", () => {
  const high: TideEvent = {
    time: new Date("2026-01-01T12:00:00Z"),
    type: "high",
    height: 1,
  };
  const low: TideEvent = {
    time: new Date("2026-01-01T18:00:00Z"),
    type: "low",
    height: -1,
  };
  expect(comparePredictions([high], [high, low]).matchRate).toBe(0.5);
  expect(comparePredictions([high, low], [high]).matchRate).toBe(0.5);
  expect(comparePredictions([high], [high, high]).matchRate).toBe(0.5);
  expect(comparePredictions([], []).matchRate).toBe(0);
});

test("requires a named chart datum and finite levels for height comparisons", async () => {
  const station = { ...(await loadStations()).byId("jma/TK")! };
  const predict = () =>
    getEnginePredictions(
      station,
      new Date("2026-01-01T00:00:00Z"),
      new Date("2026-01-02T00:00:00Z"),
    );
  const incomplete: Record<string, number>[] = [
    { CD: 0 },
    { MSL: 0 },
    { MSL: NaN, CD: 0 },
    { MSL: 0, CD: Infinity },
  ];
  for (const datums of incomplete) {
    station.datums = datums;
    expect(predict).toThrow(
      "jma/TK: cannot compare heights without finite MSL and CD levels",
    );
  }
  delete station.chart_datum;
  station.datums = { MSL: 0, MLLW: -1 };
  expect(predict).toThrow(
    "jma/TK: cannot compare heights without a chart datum",
  );
});

test("includes a subordinate high whose reference turns before the requested window", async () => {
  const db = await loadStations();
  const station = db.byId("noaa/8761557")!;
  const reference = db.byId(station.offsets!.reference)!;
  const week = getSubordinatePredictions(
    station,
    reference,
    new Date("2026-01-01T00:00Z"),
    new Date("2026-01-08T00:00Z"),
  );
  const high = week.find((event) => event.type === "high")!;
  expect(
    getSubordinatePredictions(
      station,
      reference,
      new Date(+high.time - 60_000),
      new Date(+high.time + 60_000),
    ),
  ).toEqual([high]);
});

test("predicts relative to the station's chart datum when MSL is zero", async () => {
  const station = (await loadStations()).byId("jma/TK")!;
  const start = new Date("2026-01-01T00:00:00Z");
  const end = new Date("2026-01-02T00:00:00Z");
  const datums = { MSL: 0, CD: -1.2, MLLW: -0.8 };
  const aboveChart = getEnginePredictions(
    { ...station, datums, chart_datum: "CD" },
    start,
    end,
  );
  const aboveMSL = getEnginePredictions(
    { ...station, datums, chart_datum: "MSL" },
    start,
    end,
  );
  expect(aboveChart.length).toBeGreaterThan(0);
  expect(aboveChart.map(({ time }) => time)).toEqual(
    aboveMSL.map(({ time }) => time),
  );
  aboveChart.forEach(({ height }, i) =>
    expect(height - aboveMSL[i]!.height).toBeCloseTo(1.2, 10),
  );
});
