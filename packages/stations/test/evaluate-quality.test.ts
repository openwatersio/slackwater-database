import { afterEach, describe, expect, test, vi } from "vitest";
import {
  checkChartDatum,
  checkConstituents,
  checkDatumOrdering,
  checkTidalRange,
  checkSeasonalDominance,
  hasSimilarM2,
  loadAllStations,
  RECENCY_YEAR,
  scoreAmplitude,
  scoreRecency,
  scoreSource,
  tideConflict,
  deduplicate,
  deduplicateByGauge,
} from "../evaluate-quality.ts";
import { exceeds, seasonalTerms } from "../filtering.ts";
import { load } from "../station.ts";

type Station = Parameters<typeof checkConstituents>[0];
type Constituent = { amplitude: number; phase?: number };

function station(
  constituents: Record<string, number | Constituent>,
  id = "ticon/test",
): Station {
  return {
    id,
    type: "reference",
    harmonic_constituents: Object.entries(constituents).map(([name, c]) =>
      typeof c === "number"
        ? { name, amplitude: c, phase: 10 }
        : { name, amplitude: c.amplitude, phase: c.phase ?? 10 },
    ),
  } as unknown as Station;
}

const BASE = { M2: 0.5, S2: 0.2, K1: 0.1, O1: 0.07 };

describe("observed means and astronomical bounds", () => {
  test.each([undefined, "harmonic"] as const)(
    "uses NOAA's published observed means unless the method is explicitly %s",
    (method) => {
      const s = station(BASE, "noaa/test");
      if (method) s.datums_source = method;
      s.datums = {
        HAT: 1,
        MHHW: 1.018,
        MHW: 0.9,
        MSL: 0,
        MLW: -0.9,
        MLLW: -0.99,
        LAT: -0.885,
      };
      const result = checkDatumOrdering(s, new Map());
      expect(result.fatal).toHaveLength(method ? 2 : 0);
      expect(result.warnings).toHaveLength(method ? 0 : 2);
    },
  );
  test.each([
    [0.05, 0],
    [0.0501, 2],
  ])(
    "applies the cross-period allowance at a %s m disagreement",
    (difference, fatal) => {
      const s = station(BASE);
      s.datums_source = "observed";
      s.datums = {
        HAT: 1,
        MHHW: 1 + difference!,
        MHW: 0.9,
        MSL: 0,
        MLW: -0.9,
        MLLW: -0.99,
        LAT: -0.9 + difference!,
      };
      expect(checkDatumOrdering(s, new Map()).fatal).toHaveLength(fatal!);
    },
  );
  test("rejects a large disagreement between the observation period and its harmonic model", () => {
    const s = station(BASE);
    s.datums_source = "observed";
    s.datums = {
      HAT: 1,
      MHHW: 1.2,
      MHW: 0.9,
      MSL: 0,
      MLW: -0.9,
      MLLW: -0.99,
      LAT: -0.7,
    };
    expect(checkDatumOrdering(s, new Map()).fatal).toHaveLength(2);
  });
  test.each(["observed", "harmonic"] as const)(
    "keeps cross-method bound violations as warnings only for %s means",
    (source) => {
      const s = station(BASE);
      s.datums_source = source;
      s.datums = {
        HAT: 1,
        MHHW: 1.001,
        MHW: 0.9,
        MSL: 0,
        MLW: -0.9,
        MLLW: -0.99,
        LAT: -0.899,
      };
      const result = checkDatumOrdering(s, new Map());
      expect(result.fatal).toHaveLength(source === "observed" ? 0 : 2);
      expect(result.warnings).toHaveLength(source === "observed" ? 2 : 0);
    },
  );
});

describe("checkTidalRange", () => {
  test("rejects Belle River's weak modeled tide even when the observed range clears the floor", async () => {
    const id = "belle_river_ontario-11965-can-meds";
    const { harmonic_mean_range, ...record } = await load("ticon", id);
    const legacy = { ...record, id: `ticon/${id}` };
    expect(legacy.datums_source).toBe("observed");
    expect(legacy.datums["MHW"]! - legacy.datums["MLW"]!).toBeCloseTo(0.075);
    expect(harmonic_mean_range).toBe(0.003);
    expect(checkTidalRange(legacy, new Map())).toContain("0.30cm");
    expect(
      checkTidalRange({ ...legacy, harmonic_mean_range: -1 }, new Map()),
    ).toContain("0.30cm");
    expect(
      checkTidalRange(
        { ...legacy, harmonic_mean_range: harmonic_mean_range! },
        new Map(),
      ),
    ).toContain("0.30cm");
  });

  test("accepts the observed coastal Halifax record", async () => {
    const id = "halifax-275-can-uhslc_fd";
    const s = { ...(await load("ticon", id)), id: `ticon/${id}` };
    expect(s.datums_source).toBe("observed");
    expect(s.harmonic_mean_range).toBeGreaterThan(1);
    expect(checkTidalRange(s, new Map())).toBeNull();
  });

  test("accepts the exact modeled boundary even when the observed range falls short", () => {
    const s = station(BASE);
    s.datums_source = "observed";
    s.datums = { MHW: 0.01, MLW: 0 };
    s.harmonic_mean_range = 0.02;
    expect(checkTidalRange(s, new Map())).toBeNull();
  });

  test("judges any record that stores a modeled range with observed datums on it", () => {
    const s = station(BASE);
    s.id = "smhi/2056";
    s.datums_source = "observed";
    s.datums = { MHW: 0.3, MLW: 0.1 };
    s.harmonic_mean_range = 0.013;
    expect(checkTidalRange(s, new Map())).toBe(
      "Modeled tidal range 1.30cm < 2cm threshold",
    );
    s.datums_source = "harmonic";
    expect(checkTidalRange(s, new Map())).toBeNull();
  });

  test.each([
    [0.142, 0.122],
    [0.036, 0.016],
    [0.021, 0.001],
  ])("accepts the exact 2 cm boundary at %s minus %s", (high, low) => {
    const s = station(BASE);
    s.datums = { MHW: high, MLW: low };
    expect(checkTidalRange(s, new Map())).toBeNull();
  });

  test("rejects a range below the 2 cm boundary", () => {
    const s = station(BASE);
    s.datums = { MHW: 0.141, MLW: 0.122 };
    expect(checkTidalRange(s, new Map())).toContain("Tidal range");
  });
});

test("a fit whose station has no chart datum in Stillwell is rejected", () => {
  const fit = (chart_datum: string | null) =>
    ({
      id: "smhi/1",
      source: { id: "1", name: "SMHI", stillwell: { chart_datum } },
    }) as unknown as Parameters<typeof checkChartDatum>[0];
  expect(checkChartDatum(fit(null))).toBe(
    "Stillwell names no chart datum for its station",
  );
  expect(checkChartDatum(fit("MSL"))).toBeNull();
  expect(checkChartDatum(fit(undefined as unknown as null))).not.toBeNull();
});

test("a fit Stillwell predicts no datums for has no range to pass on", () => {
  const fit = (fields: object) =>
    ({
      id: "pegelonline/1",
      type: "reference",
      harmonic_constituents: [{ name: "SA", amplitude: 0.6, phase: 10 }],
      source: { id: "1", name: "WSV", stillwell: { chart_datum: null } },
      ...fields,
    }) as unknown as Parameters<typeof checkTidalRange>[0];
  expect(checkTidalRange(fit({}), new Map())).toBe(
    "Tidal range unavailable: the record has no datums",
  );
  // Observed means are a river's weather, not a tide the constants make.
  expect(
    checkTidalRange(
      fit({
        datums: { MHW: 2.2, MLW: 1.75, MSL: 1.99 },
        datums_source: "observed",
      }),
      new Map(),
    ),
  ).toMatch(/^Modeled tidal range unavailable/);
});

test("a fit whose agency chart surface is far from its LAT is rejected", () => {
  const fit = (chart_datum: string, datums: Record<string, number>) =>
    ({
      id: "pegelonline/1",
      datums,
      source: { id: "1", name: "WSV", stillwell: { chart_datum } },
    }) as unknown as Parameters<typeof checkChartDatum>[0];
  expect(checkChartDatum(fit("SKN", { SKN: 2.49, LAT: 2 }))).toBeNull();
  expect(checkChartDatum(fit("SKN", { SKN: 1.5, LAT: 2 }))).toBeNull();
  // Exactly the bound, where the subtraction gives 0.5000000000000002.
  expect(checkChartDatum(fit("SKN", { SKN: -1.998, LAT: -2.498 }))).toBeNull();
  expect(checkChartDatum(fit("SKN", { SKN: 3.98, LAT: 2 }))).toBe(
    "Chart datum SKN is 1.98 m above the fit's LAT, more than 0.5 m",
  );
  expect(checkChartDatum(fit("SKN", { SKN: -2.89, LAT: 2 }))).toBe(
    "Chart datum SKN is 4.89 m below the fit's LAT, more than 0.5 m",
  );
  // A tidal datum is the fit's own, however far it sits from LAT.
  expect(checkChartDatum(fit("MSL", { MSL: 4, LAT: 2 }))).toBeNull();
  // A record that isn't a fit keeps the chart datum of its country.
  expect(
    checkChartDatum({
      id: "noaa/1",
      source: { id: "1", name: "NOAA" },
    } as unknown as Parameters<typeof checkChartDatum>[0]),
  ).toBeNull();
});

test("fits use a fixed source rank regardless of station ID spelling", () => {
  for (const id of ["25149", "future-dmi"])
    expect(
      scoreSource({
        id: `dmi/${id}`,
        source: { id, name: "Danish Meteorological Institute" },
      } as Station),
    ).toBe(0.495);
  // `wsv` is a TICON provider suffix with a rank of its own.
  expect(
    scoreSource({
      id: "dmi/gauge-wsv",
      source: { id: "gauge-wsv", name: "Danish Meteorological Institute" },
    } as Station),
  ).toBe(0.495);
});

describe("exceeds", () => {
  test("needs more than the 3 mm fit tolerance", () => {
    expect(exceeds(0.005, 0.002)).toBe(false);
    expect(exceeds(0.0051, 0.002)).toBe(true);
  });
});

describe("seasonalTerms", () => {
  test("puts SA_KV on SA's clock by adding the longitude of perihelion", () => {
    const { annual } = seasonalTerms([
      { name: "SA_KV", amplitude: 0.1, phase: 100 },
    ]);
    expect(annual?.phase).toBeCloseTo(23.4);
  });
});

describe("checkConstituents", () => {
  test("rejects a NOAA constituent published as not determined", () => {
    const s2 = { amplitude: 0, phase: 0 };
    expect(checkConstituents(station({ ...BASE, S2: s2 }, "noaa/1"))).toMatch(
      /not determined by the source: S2/,
    );
  });

  test("accepts a zero amplitude that carries a phase", () => {
    const s2 = { amplitude: 0, phase: 12.3 };
    expect(
      checkConstituents(station({ ...BASE, S2: s2 }, "noaa/1")),
    ).toBeNull();
  });

  test("accepts a zero amplitude at phase 0 outside NOAA", () => {
    // A TICON value below detection can round to phase 0 by chance.
    const s2 = { amplitude: 0, phase: 0 };
    expect(checkConstituents(station({ ...BASE, S2: s2 }))).toBeNull();
  });

  test("rejects a resolved P1 well above a small K1", () => {
    // Radiational forcing brings P1 level with a small K1, not to 4 times it.
    expect(
      checkConstituents(station({ ...BASE, K1: 0.003, P1: 0.013 })),
    ).toMatch(/inconsistent with the gravitational tide/);
  });

  test("ignores P1 above K1 while P1 is too small to be resolved", () => {
    expect(
      checkConstituents(station({ ...BASE, K1: 0.005, P1: 0.009 })),
    ).toBeNull();
  });

  test("ignores P1 above K1 inside the fit tolerance", () => {
    expect(
      checkConstituents(station({ ...BASE, K1: 0.02, P1: 0.023 })),
    ).toBeNull();
  });

  test("rejects P1 above a resolved K1 beyond the fit tolerance", () => {
    expect(
      checkConstituents(station({ ...BASE, K1: 0.02, P1: 0.024 })),
    ).toMatch(/inconsistent with the gravitational tide/);
  });
});

describe("scoreAmplitude", () => {
  test("ignores a child above its parent inside the fit tolerance", () => {
    expect(
      scoreAmplitude(station({ ...BASE, O1: 0.001, Q1: 0.004 })).issues,
    ).toEqual([]);
  });

  test("warns about a child above its parent beyond the fit tolerance", () => {
    expect(
      scoreAmplitude(station({ ...BASE, O1: 0.001, Q1: 0.005 })).issues,
    ).toEqual(["Q1 amplitude (0.0050) exceeds O1 (0.0010)"]);
  });

  test("ignores a parent NOAA did not determine", () => {
    const s2 = { amplitude: 0, phase: 0 };
    expect(
      scoreAmplitude(station({ ...BASE, S2: s2, K2: 0.01 }, "noaa/1")).issues,
    ).toEqual([]);
  });

  test("does not penalise a high form number", () => {
    // A diurnal Louisiana marsh: F is effectively unbounded.
    expect(
      scoreAmplitude(station({ M2: 0, S2: 0, K1: 0.024, O1: 0.023 })).issues,
    ).toEqual([]);
  });

  test("penalises a record with no principal tide at all", () => {
    expect(
      scoreAmplitude(station({ M2: 0, S2: 0, K1: 0, O1: 0 })).issues,
    ).toEqual(["No diurnal or semidiurnal constituents with amplitude > 0"]);
  });
});

describe("checkSeasonalDominance", () => {
  const dominance = (constituents: Record<string, number | Constituent>) =>
    checkSeasonalDominance(station(constituents), new Map());

  // Principal tide M2+S2+K1+O1 = 0.069 m.
  const SMALL = { M2: 0.03, S2: 0.02, K1: 0.01, O1: 0.009 };

  test("compares against the principal tide, not its largest constituent", () => {
    // SA is twice M2 but below the tide's combined daily swing.
    expect(dominance({ ...SMALL, SA: 0.06 })).toBeNull();
  });

  test("does not label a difference inside the fit tolerance", () => {
    expect(dominance({ ...SMALL, SA: 0.072 })).toBeNull();
  });

  test("labels a seasonal band beyond the fit tolerance", () => {
    expect(dominance({ ...SMALL, SA: 0.0721 })).toMatch(
      /Seasonal curve peak \(0\.072m\) exceeds the principal tide M2\+S2\+K1\+O1 \(0\.069m\)/,
    );
  });

  test("measures a subordinate on its reference's constituents", () => {
    const reference = station(
      { M2: 0.002, S2: 0.001, K1: 0.001, O1: 0.001, SA: 0.15 },
      "noaa/ref",
    );
    const subordinate = {
      id: "noaa/sub",
      type: "subordinate",
      harmonic_constituents: [],
      offsets: { reference: "noaa/ref" },
    } as unknown as Station;
    expect(
      checkSeasonalDominance(subordinate, new Map([["noaa/ref", reference]])),
    ).toMatch(/from reference noaa\/ref/);
  });

  test("measures the seasonal curve with its phases", () => {
    // In phase, SA and SSA peak together at 0.08 m, above the 0.069 m tide.
    expect(
      dominance({
        ...SMALL,
        SA: { amplitude: 0.05, phase: 0 },
        SSA: { amplitude: 0.03, phase: 0 },
      }),
    ).toMatch(/Seasonal curve peak \(0\.080m\)/);
    // Out of step, the curve peaks at 0.069 m, level with the tide.
    expect(
      dominance({
        ...SMALL,
        SA: { amplitude: 0.05, phase: 0 },
        SSA: { amplitude: 0.03, phase: 90 },
      }),
    ).toBeNull();
  });

  test("reads the seasonal terms under every source's names", () => {
    // LINZ: Sa and Ssa.
    expect(dominance({ ...SMALL, Sa: 0.08 })).toMatch(/0\.080m/);
    // Kartverket: SA_KV, whose argument is h − p′, with Ssa.
    expect(dominance({ ...SMALL, SA_KV: 0.08 })).toMatch(/0\.080m/);
  });

  test("labels a station with no principal tide", () => {
    expect(dominance({ M2: 0, S2: 0, K1: 0, O1: 0, SA: 0.06 })).toMatch(
      /yearly swing exceeds the daily one/,
    );
  });
});

describe("hasSimilarM2", () => {
  const m2 = (amplitude: number) => station({ M2: amplitude });

  test("treats amplitudes within the fit tolerance as similar", () => {
    expect(hasSimilarM2(m2(0.003), m2(0.005))).toBe(true);
  });

  test("counts exactly 3 mm apart as within the tolerance", () => {
    // 0.012 - 0.009 is 0.003000000000000001 in floating point.
    expect(hasSimilarM2(m2(0.012), m2(0.009))).toBe(true);
  });

  test("takes no evidence from two M2 values inside the tolerance", () => {
    expect(hasSimilarM2(m2(0), m2(0))).toBe(false);
    expect(hasSimilarM2(m2(0.001), m2(0.003))).toBe(false);
  });

  test("uses the ratio once M2 is large", () => {
    expect(hasSimilarM2(m2(0.3), m2(0.32))).toBe(true);
    expect(hasSimilarM2(m2(0.02), m2(0.03))).toBe(false);
  });
});

describe("scoreRecency", () => {
  afterEach(() => vi.useRealTimers());

  test("does not depend on today's date", () => {
    const station = { epoch: { start: "1983-01-01", end: "2001-12-31" } };
    const score = () => scoreRecency(station as never, new Map());
    vi.useFakeTimers({ now: new Date("2026-06-01") });
    const now = score();
    vi.setSystemTime(new Date("2040-06-01"));
    expect(score()).toBe(now);
    expect(now).toBe(1 - (RECENCY_YEAR - 2001) / 100);
  });
});

// CI's filesystem lists files in hash order, a Mac's in name order; quality
// must not depend on which.
test("weighs records in id order whatever the filesystem lists", async () => {
  const ids = (await loadAllStations()).map(({ id }) => id);
  expect(ids).toEqual([...ids].sort());
});

describe("tideConflict", () => {
  test("states a merged record's M2 disagreement as time", () => {
    // Venice: the City of Venice record runs about 46 minutes from ISPRA's.
    const cv = station({ M2: { amplitude: 0.242, phase: 284.3 } });
    const ispra = station({ M2: { amplitude: 0.233, phase: 262.2 } });
    expect(tideConflict(cv, ispra)).toMatch(/by \+9 mm and 46 min later/);
    expect(tideConflict(ispra, cv)).toMatch(/by -9 mm and 46 min earlier/);
  });

  test("passes a pair within one gauge analyzed twice", () => {
    const a = station({ M2: { amplitude: 0.5, phase: 100 } });
    const b = station({ M2: { amplitude: 0.5, phase: 104 } });
    expect(tideConflict(a, b)).toBeNull();
  });

  test("passes millimeter tides whose phase is noise", () => {
    const a = station({ M2: { amplitude: 0.002, phase: 10 } });
    const b = station({ M2: { amplitude: 0.002, phase: 60 } });
    expect(tideConflict(a, b)).toBeNull();
  });
});

test("a superseded research-quality sibling keeps a conflicting fast-delivery relay rejected", () => {
  const rq = {
    ...station(BASE, "ticon/minamitorishima-049a-jpn-uhslc_rq"),
    source: { id: "minamitorishima-049a-jpn-uhslc_rq", name: "TICON-4" },
  } as Station;
  const fd = {
    ...station({ ...BASE, M2: 0.8 }, "ticon/minamitorishima-049-jpn-uhslc_fd"),
    source: { id: "minamitorishima-049-jpn-uhslc_fd", name: "TICON-4" },
  } as Station;
  const direct = {
    ...station(BASE, "jma/MC"),
    source: { id: "MC", name: "Japan Meteorological Agency" },
  } as Station;
  const results = new Map([
    [
      rq.id,
      {
        id: rq.id,
        accepted: false,
        reason: "superseded",
        redundant: direct.id,
        score: 0,
        issues: [],
      },
    ],
    [fd.id, { id: fd.id, accepted: true, score: 71, issues: [] }],
    [direct.id, { id: direct.id, accepted: true, score: 75, issues: [] }],
  ]);
  deduplicateByGauge(
    [rq.id, fd.id, direct.id],
    new Map([rq, fd, direct].map((s) => [s.id, s])),
    results as any,
    new Map(),
  );
  expect(results.get(fd.id)).toMatchObject({
    accepted: false,
    reason: "duplicate",
    redundant: direct.id,
  });
  expect(results.get(direct.id)!.accepted).toBe(true);
});

test("a fit is ranked by score against the relays Stillwell links to its gauge", () => {
  const SMHI = "Swedish Meteorological and Hydrological Institute";
  const at = (latitude: number, s: Station) =>
    ({ ...s, latitude, longitude: 12.84 }) as Station;
  const relay = at(56.6488, {
    ...station(BASE, "ticon/halmstad_sjov-35115-swe-smhi"),
    source: { id: "halmstad_sjov-35115-swe-smhi", name: "TICON-4" },
  } as Station);
  // Another provider's relay of the gauge, under a gauge code of its own.
  const copy = at(56.6488, {
    ...station(BASE, "ticon/halmstad-hal-swe-cmems"),
    source: { id: "halmstad-hal-swe-cmems", name: "TICON-4" },
  } as Station);
  // Placed 15 km off: the link is Stillwell's, whatever the positions say.
  const linked = (same_as: string[]) =>
    at(56.79, {
      ...station(BASE, "smhi/35115"),
      source: { id: "35115", name: SMHI, stillwell: { same_as } },
    } as unknown as Station);
  const rank = (fit: Station, scores: Record<string, number>) => {
    const all = [relay, copy, fit];
    const results = new Map(
      all.map((s) => [
        s.id,
        { id: s.id, accepted: true, score: scores[s.id]!, issues: [] },
      ]),
    );
    deduplicateByGauge(
      all.map((s) => s.id),
      new Map(all.map((s) => [s.id, s])),
      results as any,
      new Map(),
    );
    return results;
  };
  const fit = linked(["gesla/halmstad_sjov-35115-swe-smhi", "uhslc/1"]);
  const won = rank(fit, { [fit.id]: 82, [relay.id]: 70, [copy.id]: 60 });
  expect(won.get(relay.id)).toMatchObject({
    accepted: false,
    reason: "duplicate",
    redundant: fit.id,
  });
  expect(won.get(copy.id)!.accepted).toBe(true);
  // A short or century-old fit scores below the relay and loses to it.
  const lost = rank(fit, { [fit.id]: 60, [relay.id]: 79, [copy.id]: 50 });
  expect(lost.get(fit.id)).toMatchObject({
    accepted: false,
    reason: "duplicate",
    redundant: relay.id,
  });
  expect(scoreSource(fit)).toBe(1);
  // Linked to both relays, the fit makes one gauge of the three records.
  const both = linked([
    "gesla/halmstad-hal-swe-cmems",
    "gesla/halmstad_sjov-35115-swe-smhi",
  ]);
  const one = rank(both, { [both.id]: 82, [relay.id]: 70, [copy.id]: 60 });
  expect([...one.values()].filter((r) => r.accepted).map((r) => r.id)).toEqual([
    both.id,
  ]);
  // Relays superseded by different operators stay two gauges.
  const apart = new Map<string, any>([
    [both.id, { id: both.id, accepted: true, score: 82, issues: [] }],
    ...[relay, copy].map((s, i): [string, any] => [
      s.id,
      {
        id: s.id,
        accepted: false,
        reason: "superseded",
        redundant: `noaa/${i}`,
        score: 0,
        issues: [],
      },
    ]),
  ]);
  expect(() =>
    deduplicateByGauge(
      [relay.id, copy.id, both.id],
      new Map(
        [
          relay,
          copy,
          both,
          station(BASE, "noaa/0"),
          station(BASE, "noaa/1"),
        ].map((s) => [s.id, s]),
      ),
      apart,
      new Map(),
    ),
  ).not.toThrow();
  // Without a link the fit joins no relay.
  const alone = rank(linked([]), {
    [fit.id]: 82,
    [relay.id]: 70,
    [copy.id]: 60,
  });
  expect([...alone.values()].every((r) => r.accepted)).toBe(true);
});

test("two fits read from Stillwell are never duplicates by position", () => {
  const WSV = "German Federal Waterways and Shipping Administration";
  const at = (latitude: number, s: Station) =>
    ({ ...s, latitude, longitude: 7.89 }) as Station;
  const fit = (latitude: number, id: string) =>
    at(latitude, {
      ...station(BASE, `pegelonline/${id}`),
      source: { id, name: WSV, stillwell: {} },
    } as unknown as Station);
  // Helgoland's two harbor gauges are 520 m apart, and TICON places its
  // record of the southern one 190 m toward the northern.
  const north = fit(54.1789, "9510070");
  const south = fit(54.1742, "9510075");
  const relay = at(54.1759, station(BASE, "ticon/sued-9510075-deu-wsv"));
  const run = (a: Station, b: Station, positions: Map<string, Station[]>) => {
    const results = new Map(
      [a, b].map((s, i) => [
        s.id,
        { id: s.id, accepted: true, score: 85 - i, issues: [] },
      ]),
    );
    deduplicate(
      [a.id, b.id],
      new Map([a, b].map((s) => [s.id, s])),
      results as any,
      new Map(),
      positions,
    );
    return results.get(b.id)!.accepted;
  };
  const pooled = new Map([[south.id, [south, relay]]]);
  expect(run(north, south, pooled)).toBe(true);
  // Not even side by side: Stillwell numbers them as two stations.
  expect(run(north, fit(54.1787, "9510075"), new Map())).toBe(true);
  // A record that isn't a fit still meets through a pooled position.
  const other = at(54.1742, station(BASE, "ticon/sued-xyz-deu-cmems"));
  expect(run(north, other, new Map([[other.id, [other, relay]]]))).toBe(false);
});

test("a relay with its own UHSLC metadata does not inherit a sibling operator", () => {
  const rq = {
    ...station(BASE, "ticon/bermuda-259b-gbr-uhslc_rq"),
    source: { id: "bermuda-259b-gbr-uhslc_rq", name: "TICON-4" },
  } as Station;
  const fd = {
    ...station({ ...BASE, M2: 0.8 }, "ticon/bermuda-259a-gbr-uhslc_rq"),
    source: { id: "bermuda-259a-gbr-uhslc_rq", name: "TICON-4" },
  } as Station;
  const direct = station(BASE, "jma/MC");
  const results = new Map([
    [
      rq.id,
      {
        id: rq.id,
        accepted: false,
        reason: "superseded",
        redundant: direct.id,
        score: 0,
        issues: [],
      },
    ],
    [fd.id, { id: fd.id, accepted: true, score: 71, issues: [] }],
    [direct.id, { id: direct.id, accepted: true, score: 75, issues: [] }],
  ]);
  deduplicateByGauge(
    [rq.id, fd.id, direct.id],
    new Map([rq, fd, direct].map((s) => [s.id, s])),
    results as any,
    new Map(),
  );
  expect(results.get(fd.id)!.accepted).toBe(true);
  expect(results.get(direct.id)!.accepted).toBe(true);
});

test("refuses a gauge group with conflicting superseded operator targets", () => {
  const ids = [
    "ticon/contradiction-999a-jpn-uhslc_rq",
    "ticon/contradiction-999b-jpn-uhslc_rq",
  ];
  const records = ids.map(
    (id) =>
      ({
        ...station(BASE, id),
        source: { id: id.slice(6), name: "TICON-4" },
      }) as Station,
  );
  const results = new Map(
    ids.map((id, i) => [
      id,
      {
        id,
        accepted: false,
        reason: "superseded",
        redundant: `jma/${i}`,
        score: 0,
        issues: [],
      },
    ]),
  ) as any;
  expect(() =>
    deduplicateByGauge(
      ids,
      new Map(records.map((s) => [s.id, s])),
      results,
      new Map(),
    ),
  ).toThrow(/operator/i);
});
