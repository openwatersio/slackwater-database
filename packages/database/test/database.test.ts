import { describe, test, expect, expectTypeOf, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { countryAliases } from "../src/index.ts";
import {
  countryByIso,
  countryByName,
  countryMatchesCode,
} from "../src/country.ts";
import * as flatbuffers from "flatbuffers";
import { buildDatabase } from "../src/database/builder.ts";
import { loadStations } from "../src/load-stations.ts";
import { openDatabase } from "../src/database/reader.ts";
import {
  FORMAT_VERSION,
  UnsupportedStationDatabaseError,
} from "../src/database/format.ts";
import { Root, Kind, DatumFrame } from "../src/generated/fbs/slackwater.ts";
import type { ChsFitData, Station, StationInput } from "../src/types.ts";
import { definedNames } from "./definitions.ts";

test("exposes current registry aliases by ISO identity", () => {
  const aliases = countryAliases("TR");
  expect(aliases).toEqual(expect.arrayContaining(["Türkiye", "Turkiye"]));
  expect(aliases).not.toContain(countryByIso("TR")?.country);
  expect(countryAliases(" tur ")).toEqual(aliases);
  expect(countryAliases("792")).toEqual(aliases);
  expect(countryAliases("CV")).toContain("Cabo Verde");
  expect(countryAliases("AN")).toEqual([]);
  expect(countryAliases("ZZ")).toEqual([]);
});

// The fixtures' sources carry no credit of their own.
const build = (
  stations: Parameters<typeof buildDatabase>[0],
  options: Partial<Parameters<typeof buildDatabase>[1]> = {},
) =>
  buildDatabase(stations, {
    credits: new Map(
      stations.flatMap(({ source }) => (source ? [[source.name, null]] : [])),
    ),
    constituents: definedNames(stations),
    ...options,
  });

expectTypeOf<Station["chart_datum"]>().toEqualTypeOf<string | undefined>();

const shipped = openDatabase(
  readFileSync(new URL("../src/generated/slackwater.tcdb", import.meta.url)),
);

describe("the shipped database file", () => {
  test("carries the TCDB file identifier", () => {
    const bytes = readFileSync(
      new URL("../src/generated/slackwater.tcdb", import.meta.url),
    );
    expect(Root.bufferHasIdentifier(new flatbuffers.ByteBuffer(bytes))).toBe(
      true,
    );
    expect(shipped.version()).toBeTruthy();
  });

  // No source defines its own constituents yet, so readers released before
  // source definitions still open the shipped file.
  test("is written at version 1 while no source changes its predictions", () => {
    expect(shipped.formatVersion()).toBe(1);
    expect(shipped.constituentDefinitionsLength()).toBeGreaterThan(0);
  });

  // One station on each side of current-charts §10's cutoff.
  test("classes Stellwagen Basin rotary and Golden Gate reversing", async () => {
    const { byId, all } = await loadStations(
      readFileSync(
        new URL("../src/generated/slackwater.tcdb", import.meta.url),
      ),
    );
    expect(byId("noaa/BOS1130")!.current!.rotary).toBe(true);
    expect(byId("noaa/SFB1203")!.current).not.toHaveProperty("rotary");
    for (const station of all.filter(({ current }) => current?.rotary)) {
      expect(station.type, station.id).toBe("reference");
      expect(station.current!.minor_constituents, station.id).toBeDefined();
    }
  });

  test("stations are sorted by id, the vector key", () => {
    let previous = "";
    for (let i = 0; i < shipped.stationsLength(); i++) {
      const id = shipped.stations(i)!.id()!;
      expect(id > previous).toBe(true);
      previous = id;
    }
  });

  // The layout the builder exists to produce: every station's prediction data
  // (constituents and datums vectors) lands together at the tail of the file,
  // every station table together at the head, so an identity scan over a
  // memory-mapped file touches only the head pages. A naive build loop
  // interleaves them, and nothing else fails when that regresses.
  test("prediction data sits after all station tables", () => {
    let highestTable = 0;
    let lowestPrediction = Infinity;
    for (let i = 0; i < shipped.stationsLength(); i++) {
      const station = shipped.stations(i)!;
      highestTable = Math.max(highestTable, station.bb_pos);
      if (station.constituentsLength() > 0)
        lowestPrediction = Math.min(
          lowestPrediction,
          station.constituents(0)!.bb_pos,
        );
      if (station.datumsLength() > 0)
        lowestPrediction = Math.min(
          lowestPrediction,
          station.datums(0)!.bb_pos,
        );
      const quality = station.quality();
      if (quality)
        lowestPrediction = Math.min(lowestPrediction, quality.bb_pos);
    }
    expect(lowestPrediction).toBeGreaterThan(highestTable);
  });
});

describe("buildDatabase", () => {
  const identity = {
    latitude: 0,
    longitude: 0,
    timezone: "Etc/UTC",
    continent: "Americas",
    source: {
      name: "Test",
      id: "test",
      published_harmonics: true,
      url: "https://example.com",
    },
    license: {
      type: "public domain",
      commercial_use: true,
      url: "https://example.com/license",
    },
  };
  const inputs: StationInput[] = [
    {
      ...identity,
      id: "test/2",
      name: "Reference",
      latitude: 47.6,
      longitude: -122.3,
      timezone: "America/Los_Angeles",
      locality: "Victoria",
      region: "British Columbia",
      region_code: "CA-BC",
      country: "Canada",
      country_code: "CA",
      continent: "Americas",
      context: "Inner Harbour",
      context_derived: false,
      cities: ["Victoria", "Esquimalt"],
      type: "reference",
      chart_datum: "MLLW",
      datums_source: "observed",
      datum_frame: "gauge",
      datum_coverage: { months: 24, observed_hours: 17520, inferred_hours: 24 },
      epoch: { start: "2007-01-01", end: "2026-01-01" },
      datum_epoch: { start: "2020-01-01", end: "2021-12-31" },
      aliases: ["Elliott Bay", "seattle"],
      harmonic_constituents: [
        { name: "M2", amplitude: 1.063, phase: 10.8 },
        { name: "S2", amplitude: 0.268, phase: 25.2 },
      ],
      datums: { MLLW: 2.419, MSL: 4.443 },
      quality: {
        id: "test/2",
        accepted: true,
        score: 87,
        factors: {
          epoch: 1,
          recency: 0.75,
          source: 1,
          quality: 1,
          amplitude: 0.5,
          coverage: 1,
        },
        issues: ["MLW (3.827) < LAT (3.831)"],
      },
    },
    {
      ...identity,
      id: "test/1",
      name: "Subordinate",
      country: "Canada",
      country_code: "CA",
      type: "subordinate",
      quality: {
        id: "test/1",
        accepted: false,
        score: 0,
        reason: "duplicate",
        redundant: "test/2",
      },
      offsets: {
        reference: "test/2",
        time: { high: 12, low: -6 },
        height: { high: 1.1, low: 0.9, type: "ratio" },
      },
    },
    {
      ...identity,
      id: "test/3",
      name: "A current",
      country: "United States",
      country_code: "US",
      // No explicit kind: the builder derives Kind.Current from `current`.
      current: {
        flood_direction: 90,
        ebb_direction: 270,
        mean_flow: 0.4,
        tide_reference: "test/2",
        magnitude_note: "9 kn flood and ebb",
        derived: {
          reference: "test/2",
          high_water_lag_minutes: 25,
          low_water_lag_minutes: 35,
        },
        offsets: {
          reference: "test/2",
          slack_before_flood: -30,
          flood_speed_ratio: 0.8,
        },
      },
    },
  ];
  const db = openDatabase(build(inputs, { version: "1.2.3" }));

  const routeInputs = [
    ...inputs,
    {
      ...inputs[0]!,
      id: "test/4",
      name: "Second Victoria provider record",
    },
  ];
  const routes = {
    tide: [
      {
        slug: "victoria",
        station_ids: ["test/2", "test/4", "test/2"],
        former_paths: ["/tides/victoria-harbour/", "/tides/victoria-harbour/"],
      },
      { slug: "alpha", station_ids: ["test/1"] },
    ],
    current: [],
  };

  test("round-trips stations sorted by id", () => {
    expect(db.version()).toBe("1.2.3");
    expect(db.stationsLength()).toBe(3);
    expect(db.stations(0)!.id()).toBe("test/1");
    expect(db.stations(1)!.id()).toBe("test/2");
    expect(db.stations(2)!.id()).toBe("test/3");
  });

  test("round-trips sorted, deduplicated route indexes", () => {
    const root = openDatabase(build(routeInputs, { version: "1.2.3", routes }));
    expect(root.tideRoutesLength()).toBe(2);
    expect(root.tideRoutes(0)!.slug()).toBe("alpha");
    const victoria = root.tideRoutes(1)!;
    expect(victoria.slug()).toBe("victoria");
    expect(victoria.stationIdsLength()).toBe(2);
    expect(victoria.stationIds(1)).toBe("test/4");
    expect(victoria.formerPathsLength()).toBe(1);
    expect(victoria.formerPaths(0)).toBe("/tides/victoria-harbour/");
  });

  test("rejects routes that point at the other station kind", () => {
    expect(() =>
      build(inputs, {
        routes: {
          tide: [{ slug: "wrong", station_ids: ["test/3"] }],
          current: [],
        },
      }),
    ).toThrow(/tide\/wrong.*current.*test\/3/);
  });

  // A source missing from the map would ship every notice without its credit.
  test("rejects a station whose source has no credit decision", () => {
    expect(() =>
      buildDatabase(inputs, {
        version: "1.2.3",
        credits: new Map(),
        constituents: definedNames(inputs),
      }),
    ).toThrow(/no credit decision for source/);
    expect(() => (buildDatabase as Function)(inputs)).toThrow(/needs credits/);
  });

  test("rejects contradictory station kinds", () => {
    expect(() => build([{ ...inputs[2]!, kind: "tide" }])).toThrow(
      /test\/3.*tide.*current/,
    );
  });

  test("rejects empty and duplicate station ids", () => {
    expect(() => build([{ ...inputs[0]!, id: "" }])).toThrow(/no id/);
    expect(() => build([inputs[0]!, { ...inputs[0]! }])).toThrow(
      /duplicate station id test\/2/,
    );
  });

  test("rejects malformed route indexes", () => {
    expect(() =>
      build(inputs, {
        routes: {
          tide: [
            { slug: "same", station_ids: ["test/1"] },
            { slug: "same", station_ids: ["test/2"] },
          ],
          current: [],
        },
      }),
    ).toThrow(/tide.*duplicate.*same/);
    expect(() =>
      build(inputs, {
        routes: {
          tide: [{ slug: "empty", station_ids: [] }],
          current: [],
        },
      }),
    ).toThrow(/tide\/empty.*no station ids/);
    expect(() =>
      build(inputs, {
        routes: {
          tide: [{ slug: "missing", station_ids: ["test/404"] }],
          current: [],
        },
      }),
    ).toThrow(/tide\/missing.*test\/404/);
  });

  test("round-trips prediction data through the name tables", () => {
    const station = db.stations(1)!;
    expect(station.constituentsLength()).toBe(2);
    const m2 = station.constituents(0)!;
    expect(db.constituentNames(m2.name())).toBe("M2");
    expect(m2.amplitude()).toBeCloseTo(1.063, 6);
    expect(m2.phase()).toBeCloseTo(10.8, 5);

    const mllw = station.datums(0)!;
    expect(db.datumNames(mllw.name())).toBe("MLLW");
    expect(mllw.value()).toBeCloseTo(2.419, 6);
    expect(station.chartDatum()).toBe("MLLW");

    const epoch = station.epoch()!;
    expect(epoch.start()).toBe("2007-01-01");
    expect(epoch.end()).toBe("2026-01-01");
    expect(station.datumEpoch()!.start()).toBe("2020-01-01");
    expect(station.datumEpoch()!.end()).toBe("2021-12-31");
    expect(station.datumFrame()).toBe(DatumFrame.Gauge);
    expect(station.datumCoverage()!.observedHours()).toBe(17520);
    expect(station.datumCoverage()!.inferredHours()).toBe(24);
    // Aliases are lower-cased per the schema contract.
    expect(station.aliases(0)).toBe("elliott bay");
    expect(station.aliases(1)).toBe("seattle");
  });

  test("distinguishes constituent-frame datums from an unspecified frame", () => {
    for (const datum_frame of ["constituent", undefined] as const) {
      const { datum_frame: _, ...base } = inputs[0]!;
      const record = { ...base, ...(datum_frame ? { datum_frame } : {}) };
      const table = openDatabase(build([record])).stations(0)!;
      expect(table.datumFrame()).toBe(
        datum_frame ? DatumFrame.Constituent : DatumFrame.Unknown,
      );
    }
  });

  test("round-trips structured station identity", () => {
    const station = db.stations(1)!;
    expect(station.locality()).toBe("Victoria");
    expect(station.region()).toBe("British Columbia");
    expect(station.regionCode()).toBe("CA-BC");
    expect(station.country()).toBe("Canada");
    expect(station.countryCode()).toBe("CA");
    expect(station.context()).toBe("Inner Harbour");
    expect(station.contextDerived()).toBe(false);
    expect(
      Array.from({ length: station.citiesLength() }, (_, i) =>
        station.cities(i),
      ),
    ).toEqual(["Victoria", "Esquimalt"]);
  });

  test("round-trips quality, gate inline and detail in the table", () => {
    const accepted = db.stations(1)!;
    expect(accepted.accepted()).toBe(true);
    expect(accepted.score()).toBe(87);
    const detail = accepted.quality()!;
    const factors = detail.factors()!;
    expect(factors.recency()).toBeCloseTo(0.75, 6);
    expect(factors.amplitude()).toBeCloseTo(0.5, 6);
    expect(detail.issuesLength()).toBe(1);
    expect(detail.issues(0)).toBe("MLW (3.827) < LAT (3.831)");
    expect(detail.reason()).toBeNull();

    const rejected = db.stations(0)!;
    expect(rejected.accepted()).toBe(false);
    expect(rejected.score()).toBe(0);
    // Factors were not provided, so they read back absent — not six zeros.
    expect(rejected.quality()!.factors()).toBeNull();
    expect(rejected.quality()!.reason()).toBe("duplicate");
    expect(rejected.quality()!.redundant()).toBe("test/2");
  });

  test("round-trips subordinate offsets", () => {
    const offsets = db.stations(0)!.offsets()!;
    expect(offsets.reference()).toBe("test/2");
    expect(offsets.timeHigh()).toBe(12);
    expect(offsets.timeLow()).toBe(-6);
    expect(offsets.heightHigh()).toBeCloseTo(1.1, 6);
  });

  test("rejects a station without a name, by id", () => {
    expect(() =>
      build([
        {
          id: "test/nameless",
          country: "United States",
          country_code: "US",
        },
      ]),
    ).toThrow(/test\/nameless has no name/);
  });

  test("accepts old display labels with their explicit country identity", () => {
    const { region_code: _region, ...base } = inputs[0]!;
    for (const [country, country_code] of [
      ["China", "CN"],
      ["Virgin Islands", "VI"],
      ["Saint Helena", "SH"],
      ["Falkland Islands (Islas Malvinas)", "FK"],
      ["Reunion", "RE"],
      ["Saint Martin", "MF"],
      ["Åland Islands", "AX"],
      ["Bonaire", "BQ"],
    ]) {
      expect(() =>
        build([{ ...base, country: country!, country_code: country_code! }]),
      ).not.toThrow();
      expect(() =>
        build([{ ...base, country: country!, country_code: "US" }]),
      ).toThrow(/does not match/);
    }
    expect(() =>
      build([{ ...base, country: "Virgin Islands", country_code: "VG" }]),
    ).toThrow(/does not match/);
  });

  test("identifies country codes outside the pinned corpus clearly", () => {
    const { region_code: _region, ...base } = inputs[0]!;
    expect(() =>
      build([{ ...base, country: "Afghanistan", country_code: "AF" }]),
    ).toThrow(/unsupported country_code AF in the pinned country dataset/);
  });

  test("rejects missing, unknown, and mismatched country codes by station id", () => {
    const missing = { ...inputs[0]!, id: "test/missing" };
    delete missing.country_code;
    expect(() => build([missing])).toThrow(/test\/missing.*country_code/);
    expect(() =>
      build([{ ...inputs[0]!, id: "test/bad", country_code: "CAN" }]),
    ).toThrow(/test\/bad.*country_code/);
    expect(() =>
      build([{ ...inputs[0]!, id: "test/unknown", country_code: "ZZ" }]),
    ).toThrow(/test\/unknown.*ZZ/);
    expect(() =>
      build([
        {
          ...inputs[0]!,
          id: "test/mismatch",
          country: "Canada",
          country_code: "US",
        },
      ]),
    ).toThrow(/test\/mismatch.*Canada.*US/);
    expect(() =>
      build([
        {
          ...inputs[0]!,
          id: "test/region",
          region_code: "US-WA",
        },
      ]),
    ).toThrow(/test\/region.*US-WA.*CA/);
  });

  test("rejects incomplete public station identity", () => {
    expect(() =>
      build([{ ...inputs[0]!, id: "test/incomplete", timezone: "" }]),
    ).toThrow(/test\/incomplete.*timezone/);
  });

  test("round-trips current stations", () => {
    const station = db.stations(2)!;
    expect(station.kind()).toBe(Kind.Current);
    const current = station.current()!;
    expect(current.floodDirection()).toBe(90);
    expect(current.ebbDirection()).toBe(270);
    expect(current.meanFlow()).toBeCloseTo(0.4, 6);
    expect(current.tideReference()).toBe("test/2");
    expect(current.magnitudeNote()).toBe("9 kn flood and ebb");
    const derived = current.derived()!;
    expect(derived.reference()).toBe("test/2");
    expect(derived.highWaterLagMinutes()).toBe(25);
    expect(derived.lowWaterLagMinutes()).toBe(35);
    const offsets = current.offsets()!;
    expect(offsets.reference()).toBe("test/2");
    expect(offsets.slackBeforeFlood()).toBe(-30);
    expect(offsets.floodSpeedRatio()).toBeCloseTo(0.8, 6);
  });

  test("round-trips minor-only names, small amplitudes and measured zeros", async () => {
    const input: StationInput = {
      ...inputs[2]!,
      id: "test/vector",
      harmonic_constituents: [{ name: "M2", amplitude: 2, phase: 100 }],
      current: {
        mean_flow: -0.619,
        minor_mean_flow: 0,
        azimuth: 0,
        minor_constituents: [
          { name: "Q1", amplitude: 0.001, phase: 90 },
          { name: "K1", amplitude: 0, phase: 12.3 },
        ],
      },
    };
    const { byId } = await loadStations(build([input]));
    const station = byId("test/vector")!;
    expect(station.harmonic_constituents[0]!.name).toBe("M2");
    const current = station.current!;
    expect(current.minor_mean_flow).toBe(0);
    expect(current.azimuth).toBe(0);
    expect(current.minor_constituents).toHaveLength(2);
    const [q1, k1] = current.minor_constituents!;
    expect(q1!.name).toBe("Q1");
    expect(q1!.amplitude).toBeCloseTo(0.001, 8);
    expect(q1!.phase).toBe(90);
    expect(k1!.name).toBe("K1");
    expect(k1!.amplitude).toBe(0);
    expect(k1!.phase).toBeCloseTo(12.3, 5);
  });

  test("keeps minor scalars absent or measured independently", async () => {
    for (const value of [undefined, 0, -0.25]) {
      const current =
        value === undefined ? {} : { minor_mean_flow: value, azimuth: 0 };
      const { byId } = await loadStations(build([{ ...inputs[2]!, current }]));
      const read = byId("test/3")!.current!;
      expect(read.minor_mean_flow).toBe(value);
      expect(read.azimuth).toBe(value === undefined ? undefined : 0);
      expect(read).not.toHaveProperty("minor_constituents");
    }
  });

  test("reads a database predating minor-axis fields without inventing zero measurements", async () => {
    const bytes = readFileSync(
      new URL("fixtures/pre-minor-current.tcdb", import.meta.url),
    );
    const { byId } = await loadStations(bytes);
    const current = byId("test/current")!.current!;
    expect(current.mean_flow).toBeCloseTo(0.4, 6);
    expect(current).not.toHaveProperty("minor_constituents");
    expect(current).not.toHaveProperty("minor_mean_flow");
    expect(current).not.toHaveProperty("azimuth");
    expect(current).not.toHaveProperty("rotary");
  });

  const vector = (current: StationInput["current"]): StationInput => ({
    ...inputs[2]!,
    id: "test/vector",
    harmonic_constituents: [{ name: "M2", amplitude: 2, phase: 100 }],
    current: {
      azimuth: 90,
      minor_constituents: [{ name: "M2", amplitude: 1.5, phase: 10 }],
      ...current,
    },
  });

  test("round-trips the rotary class, written only where true", async () => {
    const rotary = await loadStations(build([vector({ rotary: true })]));
    expect(rotary.byId("test/vector")!.current!.rotary).toBe(true);
    const reversing = build([vector({})]);
    expect(
      (await loadStations(reversing)).byId("test/vector")!.current,
    ).not.toHaveProperty("rotary");
    const table = openDatabase(reversing).stations(0)!.current()!;
    expect(table.rotary()).toBe(false);
  });

  test("refuses the rotary class outside a harmonic record with minor-axis constants", () => {
    expect(() => build([vector({ rotary: false as unknown as true })])).toThrow(
      /rotary must be true/,
    );
    expect(() =>
      build([{ ...vector({ rotary: true }), type: "subordinate" }]),
    ).toThrow(
      /only a harmonic record with major and minor-axis constants and no subordinate offsets or CHS fit/,
    );
    expect(() =>
      build([vector({ rotary: true, minor_constituents: [] })]),
    ).toThrow(
      /only a harmonic record with major and minor-axis constants and no subordinate offsets or CHS fit/,
    );
    expect(() =>
      build([
        vector({
          rotary: true,
          chs_fit: { tier: "online", evidence: "fit-2026-10-22-8f85912-r2" },
        }),
      ]),
    ).toThrow(
      /only a harmonic record with major and minor-axis constants and no subordinate offsets or CHS fit/,
    );
    expect(() =>
      build([{ ...vector({ rotary: true }), harmonic_constituents: [] }]),
    ).toThrow(
      /only a harmonic record with major and minor-axis constants and no subordinate offsets or CHS fit/,
    );
    expect(() =>
      build([vector({ rotary: true, offsets: { reference: "test/vector" } })]),
    ).toThrow(
      /only a harmonic record with major and minor-axis constants and no subordinate offsets or CHS fit/,
    );
  });

  test("keeps both axes behind all identity tables", () => {
    const bytes = build(
      Array.from({ length: 4 }, (_, i) => ({
        ...inputs[2]!,
        id: `test/vector-${i}`,
        harmonic_constituents: [{ name: "M2", amplitude: i + 1, phase: 100 }],
        current: {
          minor_constituents: [{ name: "Q1", amplitude: i + 0.001, phase: 90 }],
        },
      })),
    );
    const db = openDatabase(bytes);
    let highestTable = 0,
      lowestPrediction = Infinity;
    for (let i = 0; i < db.stationsLength(); i++) {
      const station = db.stations(i)!;
      highestTable = Math.max(highestTable, station.bb_pos);
      lowestPrediction = Math.min(
        lowestPrediction,
        station.constituents(0)!.bb_pos,
        station.current()!.minorConstituents(0)!.bb_pos,
      );
    }
    expect(lowestPrediction).toBeGreaterThan(highestTable);
  });

  test.each([
    { minor_mean_flow: NaN },
    { azimuth: Infinity },
    { minor_constituents: [{ name: "M2", amplitude: Infinity, phase: 0 }] },
    { minor_constituents: [{ name: "M2", amplitude: 0, phase: NaN }] },
  ])("rejects invalid vector data %j", (current) => {
    expect(() => build([{ ...inputs[2]!, current }])).toThrow(
      /test\/3.*(minor|azimuth)/i,
    );
  });

  test("round-trips chs_fit", async () => {
    const evidence = "fit-2026-10-22-8f85912-r2";
    const fits: ChsFitData[] = [
      { tier: "bounded", days: 210, slack_bound_minutes: 45, evidence },
      { tier: "final", days: 210, provisional_slack_minutes: 35, evidence },
      {
        tier: "online",
        miss: { clause: "slack_worst", value: 47.4 },
        miss_context: "rapids",
        evidence,
      },
      {
        tier: "online",
        miss: { clause: "peak_speed", value: 0.55, near_bar: true },
        evidence,
      },
      {
        tier: "online",
        miss: { clause: "slack_median", value: null },
        evidence,
      },
    ];
    const fitted = fits.map((chs_fit, i) => ({
      ...inputs[2]!,
      id: `test/fit-${i}`,
      current: { flood_direction: 90, chs_fit },
    }));
    const bytes = build([...inputs, ...fitted]);
    const { byId } = await loadStations(bytes);
    fits.forEach((fit, i) => {
      const read = byId(`test/fit-${i}`)!.current!.chs_fit;
      expect(read).toEqual(fit);
      expect(read).toStrictEqual(fit);
    });
    const nullMiss = byId("test/fit-4")!.current!.chs_fit!;
    expect(nullMiss.miss!.value).toBeNull();
  });

  test("rejects chs_fit numbers its ushort fields cannot hold", () => {
    const fit = (chs_fit: ChsFitData) => [
      { ...inputs[2]!, id: "test/fit-range", current: { chs_fit } },
    ];
    const evidence = "fit-2026-10-22-8f85912-r2";
    expect(() =>
      build(fit({ tier: "final", days: 70000 as 60, evidence })),
    ).toThrow(/test\/fit-range.*chs_fit\.days 70000/);
    expect(() =>
      build(
        fit({ tier: "bounded", days: 60, slack_bound_minutes: 0, evidence }),
      ),
    ).toThrow(/chs_fit\.slack_bound_minutes 0/);
    expect(() =>
      build(
        fit({
          tier: "final",
          days: 210,
          provisional_slack_minutes: 37.5,
          evidence,
        }),
      ),
    ).toThrow(/chs_fit\.provisional_slack_minutes 37\.5/);
  });

  test("an unknown chs_fit tier reads as online", async () => {
    const bytes = build([
      ...inputs,
      {
        ...inputs[2]!,
        id: "test/fit-unknown",
        current: {
          flood_direction: 90,
          chs_fit: {
            tier: "final",
            days: 210,
            evidence: "fit-2026-10-22-8f85912-r2",
          },
        },
      },
    ]);
    const root = openDatabase(bytes);
    const station = Array.from({ length: root.stationsLength() }, (_, i) =>
      root.stations(i)!,
    ).find((t) => t.id() === "test/fit-unknown")!;
    const fit = station.current()!.chsFit()!;
    // Raw value 3 is past the last tier this reader knows.
    const tierOffset = fit.bb!.__offset(fit.bb_pos, 4);
    expect(tierOffset).not.toBe(0);
    bytes[fit.bb_pos + tierOffset] = 3;
    expect(fit.tier() as number).toBe(3);
    const { byId } = await loadStations(bytes);
    const read = byId("test/fit-unknown")!.current!.chs_fit!;
    expect(read.tier).toBe("online");
    expect(read.days).toBeUndefined();
    expect(read.evidence).toBe("fit-2026-10-22-8f85912-r2");
  });

  test("a current without chs_fit reads none", async () => {
    const bytes = build(inputs);
    const { byId } = await loadStations(bytes);
    expect(byId("test/3")!.current!.chs_fit).toBeUndefined();
  });

  test("exposes kind eagerly and current data lazily", async () => {
    const bytes = build(inputs, { version: "1.2.3" });
    const { Station: FlatBufferStation } =
      await import("../src/generated/fbs/slackwater.ts");
    const currentAccessor = vi.spyOn(FlatBufferStation.prototype, "current");

    try {
      const { byId } = await loadStations(bytes);
      const station = byId("test/3")!;
      expect(station.kind).toBe("current");
      expect(currentAccessor).not.toHaveBeenCalled();
      const current = station.current!;
      expect(current).toMatchObject({
        flood_direction: 90,
        ebb_direction: 270,
        tide_reference: "test/2",
        magnitude_note: "9 kn flood and ebb",
        derived: {
          reference: "test/2",
          high_water_lag_minutes: 25,
          low_water_lag_minutes: 35,
        },
        offsets: {
          reference: "test/2",
          slack_before_flood: -30,
        },
      });
      expect(current.mean_flow).toBeCloseTo(0.4, 6);
      expect(current.offsets?.flood_speed_ratio).toBeCloseTo(0.8, 6);
      expect(currentAccessor).toHaveBeenCalledTimes(1);
    } finally {
      currentAccessor.mockRestore();
    }
  });

  test("inherits datum frame and reduction method with the reference's values", async () => {
    const bytes = build(inputs);
    const { byId } = await loadStations(bytes);
    const reference = byId("test/2")!;
    const subordinate = byId("test/1")!;
    expect(reference.datum_frame).toBe("gauge");
    expect(subordinate.datum_frame).toBe(reference.datum_frame);
    expect(reference.datum_coverage).toEqual({
      months: 24,
      observed_hours: 17520,
      inferred_hours: 24,
    });
    expect(subordinate.datum_coverage).toEqual(reference.datum_coverage);
    expect(subordinate.datums_source).toBe("observed");
    expect(subordinate.datums).toEqual(reference.datums);
    expect(byId("test/3")!.datum_frame).toBeUndefined();
    expect(byId("test/3")!.datum_coverage).toBeUndefined();
  });

  test("preserves absent current measurements without confusing them with zero", async () => {
    const sparse = structuredClone(inputs);
    sparse[2]!.current = {
      ebb_direction: 0,
      offsets: { reference: "test/2", flood_time: 0 },
    };
    const bytes = build(sparse);

    const { byId } = await loadStations(bytes);
    expect(byId("test/3")!.current).toEqual({
      ebb_direction: 0,
      offsets: { reference: "test/2", flood_time: 0 },
    });
  });
});

describe("format version", () => {
  const withFormat = (formatVersion: number) => {
    const builder = new flatbuffers.Builder();
    Root.startRoot(builder);
    Root.addFormatVersion(builder, formatVersion);
    Root.finishRootBuffer(builder, Root.endRoot(builder));
    return builder.asUint8Array();
  };

  test("opens files up to its own version, and those written before the field", () => {
    expect(openDatabase(withFormat(FORMAT_VERSION)).formatVersion()).toBe(
      FORMAT_VERSION,
    );
    expect(openDatabase(withFormat(0)).formatVersion()).toBe(0);
  });

  test("refuses a buffer whose root table is cut off", () => {
    const whole = withFormat(FORMAT_VERSION);
    const view = new DataView(whole.buffer, whole.byteOffset);
    const root = view.getUint32(0, true);
    const tableSize = view.getUint16(
      root - view.getInt32(root, true) + 2,
      true,
    );
    // The last cut keeps the format version but not the whole table.
    for (const length of [8, whole.length - 2, root + tableSize - 1]) {
      expect(() => openDatabase(whole.slice(0, length))).toThrow(
        "Invalid station database",
      );
    }
  });

  test("refuses a newer version", () => {
    expect(() => openDatabase(withFormat(FORMAT_VERSION + 1))).toThrow(
      expect.objectContaining({
        name: "UnsupportedStationDatabaseError",
        formatVersion: FORMAT_VERSION + 1,
      }) as UnsupportedStationDatabaseError,
    );
  });
});

test("the builder accepts every cached source country label with its stored identity", () => {
  const root = fileURLToPath(new URL("../../../data/", import.meta.url));
  let checked = 0;
  for (const path of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!path.endsWith(".json")) continue;
    const record = JSON.parse(readFileSync(join(root, path), "utf8"));
    if (typeof record.country !== "string") continue;
    expect(countryMatchesCode(record.country, record.country_code), path).toBe(
      true,
    );
    checked++;
  }
  expect(checked).toBeGreaterThan(0);
}, 30_000);

test("every supported current ISO identity round-trips its own display label", () => {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  let checked = 0;
  for (const a of alphabet)
    for (const b of alphabet) {
      const code = a + b;
      const country = countryByIso(code);
      if (!country) continue;
      expect(
        countryByName(country.country)?.iso2,
        `${code}: ${country.country}`,
      ).toBe(code);
      checked++;
    }
  expect(checked).toBeGreaterThan(0);
});
