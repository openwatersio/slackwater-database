import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import currentBundle from "../../../sources/noaa-current/currents.json" with { type: "json" };
import type { StationInput } from "@slackwater/database";
import { databaseConstituents } from "../constituent-definitions.ts";
import { currentInputs, type CurrentBundle } from "../current-input.ts";
import {
  markRotary,
  meanRatio,
  modelKey,
  ROTARY_CUTOFF,
  rotaryModel,
  rotaryRatios,
  yearRatio,
  yearRatios,
} from "../rotary.ts";

// The stations current-charts §10 names, with the ratios it states.
const SECTION_10: Record<string, number> = {
  "noaa/SEA1003": 0.47,
  "noaa/PUG1717": 0.45,
  "noaa/SFB1212": 0.38,
  "noaa/DEB2113": 0.38,
  "noaa/PUG1527": 0.28,
  "noaa/SFB1203": 0.26,
  "noaa/PUG1716": 0.62,
  "noaa/PUG1607": 0.67,
  "noaa/PUG1611": 0.68,
  "noaa/SFB1222": 0.85,
  "noaa/BOS1130": 0.85,
  "noaa/SFB1218": 0.53,
  "noaa/MIH0812": 0.53,
  "noaa/CFR1625": 0.5,
  // §10's known limitation: 0.49 across the published azimuth.
  "noaa/KOD0921": 0.49,
};

const bundle = currentBundle as unknown as CurrentBundle;
const named = currentInputs({
  stations: bundle.stations.filter(({ id }) => `noaa/${id}` in SECTION_10),
}) as StationInput[];
const constituents = databaseConstituents(named);
// Two threads still take the worker path, and leave the other test files
// the rest of the machine.
const ratios = rotaryRatios(named, constituents, { threads: 2 });

describe("rotary ratio", () => {
  test("agrees with every station current-charts §10 names", async () => {
    const measured = await ratios;
    expect([...measured.keys()].sort()).toEqual(Object.keys(SECTION_10).sort());
    for (const [id, stated] of Object.entries(SECTION_10))
      expect(Math.abs(measured.get(id)! - stated), id).toBeLessThanOrEqual(
        0.01,
      );
  }, 120_000);

  test("marks Stellwagen Basin rotary and Golden Gate reversing", async () => {
    const measured = await ratios;
    expect(measured.get("noaa/BOS1130")).toBeCloseTo(0.854, 2);
    expect(measured.get("noaa/SFB1203")).toBeCloseTo(0.262, 2);
    const stations = structuredClone(named);
    markRotary(stations, measured);
    const rotary = stations.filter(({ current }) => current?.rotary);
    expect(rotary.map(({ id }) => id).sort()).toEqual([
      "noaa/BOS1130",
      "noaa/PUG1607",
      "noaa/PUG1611",
      "noaa/PUG1716",
      "noaa/SFB1222",
    ]);
    for (const { id, current } of stations)
      if (!current?.rotary) expect(current, id).not.toHaveProperty("rotary");
  }, 120_000);

  test("is the class at the cutoff itself", () => {
    const [station] = structuredClone(named);
    markRotary([station!], new Map([[station!.id, ROTARY_CUTOFF]]));
    expect(station!.current!.rotary).toBe(true);
    markRotary([station!], new Map([[station!.id, ROTARY_CUTOFF - 1e-9]]));
    expect(station!.current).not.toHaveProperty("rotary");
  });
});

// One M2 line on each axis: the ellipse's axes are the two amplitudes, so the
// ratio is the minor amplitude over the major whatever the year's node factor.
// Ten-minute samples land within 0.1% of each peak.
describe("rotary ratio of a single constituent", () => {
  const [base] = structuredClone(
    named.filter(({ id }) => id === "noaa/BOS1130"),
  );
  const station = (major: number, minor: number, minorPhase: number) => ({
    ...base!,
    harmonic_constituents: [{ name: "M2", amplitude: major, phase: 0 }],
    current: {
      ...base!.current!,
      mean_flow: 0,
      minor_mean_flow: 0,
      minor_constituents: [{ name: "M2", amplitude: minor, phase: minorPhase }],
    },
  });
  const model = (s: StationInput) => rotaryModel(s, databaseConstituents([s]))!;

  test("is the ellipse's axis ratio for a turning current", () => {
    expect(yearRatio(model(station(1, 0.6, 90)), 2026)).toBeCloseTo(0.6, 2);
  });

  test("is the same for a current reversing along a line off the azimuth", () => {
    expect(yearRatio(model(station(1, 0.6, 0)), 2026)).toBeCloseTo(0.6, 2);
  });

  test("refuses a model with no along-axis flow", () => {
    expect(() => yearRatios(model(station(0, 0.6, 90)), "test/still")).toThrow(
      /test\/still: 2026: no finite rotary ratio/,
    );
  });
});

describe("rotary scope", () => {
  const [reference] = structuredClone(
    named.filter(({ id }) => id === "noaa/BOS1130"),
  );
  const scoped = (station: StationInput) =>
    rotaryModel(station, databaseConstituents([station]));

  test("takes a harmonic record with minor-axis constants", () => {
    expect(scoped(reference!)).toBeDefined();
  });

  test("leaves out a subordinate, a CHS gate and a record without a minor axis", () => {
    const current = reference!.current!;
    expect(scoped({ ...reference!, type: "subordinate" })).toBeUndefined();
    expect(
      scoped({ ...reference!, harmonic_constituents: [] }),
    ).toBeUndefined();
    expect(
      scoped({
        ...reference!,
        current: { ...current, offsets: { reference: "noaa/BOS1111" } },
      }),
    ).toBeUndefined();
    expect(
      scoped({
        ...reference!,
        current: { ...current, chs_fit: { tier: "online", evidence: "e" } },
      }),
    ).toBeUndefined();
    const { minor_constituents: _, ...scalar } = current;
    expect(scoped({ ...reference!, current: scalar })).toBeUndefined();
    expect(
      scoped({
        ...reference!,
        current: { ...current, minor_constituents: [] },
      }),
    ).toBeUndefined();
  });

  test("predicts from the 32-bit values the file stores", () => {
    const model = scoped(reference!)!;
    for (const { amplitude, phase } of [
      ...model.constituents,
      ...model.minorConstituents,
    ]) {
      expect(Math.fround(amplitude)).toBe(amplitude);
      expect(Math.fround(phase)).toBe(phase);
    }
    expect(Math.fround(model.azimuth!)).toBe(model.azimuth);
  });

  test("keys a model by its inputs", () => {
    const model = scoped(reference!)!;
    expect(modelKey(scoped(structuredClone(reference!))!)).toBe(
      modelKey(model),
    );
    const moved = structuredClone(reference!);
    moved.current!.azimuth! += 1;
    expect(modelKey(scoped(moved)!)).not.toBe(modelKey(model));
    const minor = structuredClone(reference!);
    minor.current!.minor_constituents![0]!.amplitude += 0.01;
    expect(modelKey(scoped(minor)!)).not.toBe(modelKey(model));
  });
});

describe("rotary cache", () => {
  const [reference] = named.filter(({ id }) => id === "noaa/BOS1130");
  const one = [reference!];
  const single = databaseConstituents(one);

  test("reuses a cached ratio", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "rotary-")), "ratios.json");
    const key = modelKey(rotaryModel(reference!, single)!);
    writeFileSync(
      path,
      JSON.stringify({ [key]: [0.1, 0.2, 0.3], stale: [1, 1, 1] }),
    );
    expect(
      (await rotaryRatios(one, single, { cachePath: path })).get(reference!.id),
    ).toBe(meanRatio([0.1, 0.2, 0.3]));
    // A key no record uses any more leaves the cache.
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      [key]: [0.1, 0.2, 0.3],
    });
  });

  test("predicts a missing or malformed entry and stores it", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "rotary-")), "ratios.json");
    const key = modelKey(rotaryModel(reference!, single)!);
    writeFileSync(path, JSON.stringify({ [key]: [0.1], stale: [1, 1, 1] }));
    const ratio = (await rotaryRatios(one, single, { cachePath: path })).get(
      reference!.id,
    )!;
    expect(ratio).toBeCloseTo(0.854, 2);
    const cache = JSON.parse(readFileSync(path, "utf8"));
    expect(Object.keys(cache)).toEqual([key]);
    expect(meanRatio(cache[key])).toBe(ratio);
  }, 60_000);
});
