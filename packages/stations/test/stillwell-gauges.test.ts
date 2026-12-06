import { describe, expect, it } from "vitest";
import {
  GAUGE_MAX_INTERVAL_S,
  GAUGE_QUIET_DAYS,
  pickGauges,
  refreshed,
  type GaugeRow,
} from "../stillwell-gauges.ts";

const row = (id: string, over: Partial<GaugeRow> = {}): GaugeRow => ({
  id,
  tide_station: "noaa/9447130",
  live: true,
  commercial_use: true,
  status: "active",
  first: "1899-01-01T08:00:00Z",
  last: "2026-12-05T12:00:00Z",
  interval_s: 360,
  frame: "gauge",
  chart_datum: "MLLW",
  preferred: id,
  ...over,
});
const NOW = Date.parse("2026-12-05T18:00:00Z");
const pick = (rows: GaugeRow[]) => pickGauges(rows, NOW);

describe("pickGauges", () => {
  it("lists the gauge to ask for a tide station, with the datum its levels come on", () => {
    expect(pick([row("coops/9447130")])).toEqual({
      "noaa/9447130": { gauge: "coops/9447130", datum: "MLLW" },
    });
  });

  it("lists no gauge the page could not draw from", () => {
    const not: Partial<GaugeRow>[] = [
      { live: false },
      { commercial_use: false },
      { status: "inactive" },
      { first: null },
      { tide_station: null },
      { chart_datum: null },
      { interval_s: null },
      // Levels the page can't set beside a prediction without a constant error.
      { frame: "source" },
      { frame: "unknown" },
      { frame: null },
      // Too slow for the strip, which breaks its line at any hole longer than a gauge stays fresh.
      { interval_s: 3600 },
      { interval_s: GAUGE_MAX_INTERVAL_S + 1 },
      { interval_s: 0 },
      { interval_s: -1 },
      // A gauge that has sent nothing for days is one the page would ask on every visit for nothing.
      { last: null },
      {
        last: new Date(NOW - (GAUGE_QUIET_DAYS + 1) * 86_400_000).toISOString(),
      },
      // An id that isn't shaped like one never goes into a request.
      { id: "coops/../sources" },
      { id: "coops" },
      { id: "coops/9447130?x=1" },
      { tide_station: "noaa/9447130 " },
    ];
    for (const over of not)
      expect(pick([row("coops/9447130", over)]), JSON.stringify(over)).toEqual(
        {},
      );
  });

  it("picks the series its gauge prefers, then the one that reports most often, then by name", () => {
    const copy = row("gesla/seattle", {
      preferred: "coops/9447130",
      interval_s: 60,
    });
    expect(pick([copy, row("coops/9447130")])["noaa/9447130"]?.gauge).toBe(
      "coops/9447130",
    );
    const slow = row("a/slow", { preferred: "x/elsewhere", interval_s: 900 });
    const fast = row("b/fast", { preferred: "x/elsewhere", interval_s: 300 });
    expect(pick([slow, fast])["noaa/9447130"]?.gauge).toBe("b/fast");
    const one = row("b/one", { preferred: "x/elsewhere" });
    const two = row("a/two", { preferred: "x/elsewhere" });
    expect(pick([one, two])["noaa/9447130"]?.gauge).toBe("a/two");
  });

  it("lists tide stations in one order whatever order the rows came in, so a refresh that changes nothing changes no file", () => {
    const rows = [
      row("coops/2", { tide_station: "noaa/2" }),
      row("kartverket/OSL", {
        tide_station: "kartverket/OSL",
        chart_datum: "CD",
      }),
      row("coops/1", { tide_station: "noaa/1" }),
    ];
    expect(Object.keys(pick(rows))).toEqual([
      "kartverket/OSL",
      "noaa/1",
      "noaa/2",
    ]);
    expect(JSON.stringify(pick([...rows].reverse()))).toBe(
      JSON.stringify(pick(rows)),
    );
  });
});

describe("refreshed", () => {
  it("refuses a new list in which one source has lost most of its gauges, however small a share of the whole", () => {
    const norway = Object.fromEntries(
      Array.from({ length: 33 }, (_, i) => [
        `kartverket/N${i}`,
        { gauge: `kartverket/N${i}`, datum: "CD" },
      ]),
    );
    expect(refreshed({ ...list(237), ...norway }, list(237))).toMatch(
      /kartverket.*lost/,
    );
    const some = Object.fromEntries(Object.entries(norway).slice(0, 30));
    expect(
      refreshed({ ...list(237), ...norway }, { ...list(237), ...some }),
    ).toBe("take");
    // A source with only a few gauges can lose them all in an ordinary change.
    expect(
      refreshed(
        { ...list(237), "one/A": { gauge: "one/A", datum: "CD" } },
        list(237),
      ),
    ).toBe("take");
  });

  const list = (n: number, from = 0) =>
    Object.fromEntries(
      Array.from({ length: n }, (_, i) => [
        `noaa/${from + i}`,
        { gauge: `coops/${from + i}`, datum: "MLLW" },
      ]),
    );

  it("takes a new list that keeps most of the gauges it had", () => {
    expect(refreshed(list(270), list(280))).toBe("take");
    expect(refreshed(list(270), list(240))).toBe("take");
  });

  it("refuses a new list that has lost a large share of the gauges it had, which reads as a partial file", () => {
    // Every gauge under one prefix gone: enough left to look like a list, too few to be the whole one.
    expect(refreshed(list(270), list(128))).toMatch(/lost/);
    expect(refreshed(list(270), list(270, 1000))).toMatch(/lost/);
    expect(refreshed(list(270), {})).toMatch(/lost/);
  });

  it("takes any list when it had none to compare with", () => {
    expect(refreshed({}, list(3))).toBe("take");
  });
});
