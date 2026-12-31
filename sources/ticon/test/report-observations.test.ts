import { describe, expect, test } from "vitest";
import { floorShare, monthlyTide } from "../report-observations.ts";

const HOUR = 3_600_000;
const START = Date.parse("2020-01-01T00:00:00Z");
/** Hourly M2 of 1 m with K1 and O1, read `late` hours late by the gauge's clock. */
const tide = (hours: number, late: (hour: number) => number = () => 0) =>
  Array.from({ length: hours }, (_, h) => ({
    time: new Date(START + h * HOUR),
    level: [
      [1, 28.9841042],
      [0.4, 15.0410686],
      [0.25, 13.9430356],
    ].reduce(
      (sum, [size, speed]) =>
        sum + size! * Math.cos(((h - late(h)) * speed! * Math.PI) / 180),
      0,
    ),
  }));

describe("floorShare", () => {
  test("is small for a gauge that reads the whole tide", () => {
    expect(floorShare(tide(8760))).toBeLessThan(0.1);
  });

  test("is the time a gauge stands dry", () => {
    const dry = tide(8760).map((s) => ({ ...s, level: Math.max(s.level, 0) }));
    expect(floorShare(dry)).toBeGreaterThan(0.4);
  });
});

describe("monthlyTide", () => {
  // M2 alone can't tell 5 h later from 7.4 h earlier.
  test.each([3, 5, 8, -7.4])("finds a clock that moves by %s h", (move) => {
    const year = monthlyTide(tide(8736, (h) => (h < 4368 ? 0 : move)));
    expect(year).toHaveLength(13);
    expect(year[0]!.hoursLater).toBe(0);
    expect(year[12]!.hoursLater).toBeCloseTo(move, 1);
    expect(year[12]!.amplitude).toBeCloseTo(1, 1);
  });
});
