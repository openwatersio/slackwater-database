import { readFileSync } from "node:fs";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { describe, expect, test } from "vitest";
import { planImport, type ImportContext } from "../import.ts";
import { readSource } from "../store.ts";

// Three of SMHI's stations as Stillwell published them on 2 December 2026:
// Stockholm (2069), a 19-year fit; Varberg (2104), a 4-year fit with L2 and
// 2N2 inferred; and Draghällan (2062), which has no fit.
const FIXTURES = join(import.meta.dirname, "fixtures");
const files = await readSource("smhi", FIXTURES);

const context: ImportContext = {
  sourceName: "Swedish Meteorological and Hydrological Institute",
  nodeCorrections: "schureman",
  engine: "1.0.0-beta.17",
};
const ajv = new (Ajv2020 as any)({ allErrors: true, strict: false });
(addFormats as any)(ajv);
const validate = ajv.compile(
  JSON.parse(
    readFileSync(
      join(FIXTURES, "..", "..", "..", "..", "schemas", "station.schema.json"),
      "utf8",
    ),
  ),
);

describe("readSource", () => {
  test("reads each file's rows for the source", () => {
    expect(files.fits.map((f) => f.id).sort()).toEqual([
      "smhi/2062",
      "smhi/2069",
      "smhi/2104",
    ]);
    expect(files.constituents).toHaveLength(2 * 378);
    expect(files.datums).toHaveLength(2);
    const fit = files.fits.find((f) => f.id === "smhi/2069")!;
    expect(fit.since).toEqual(new Date("2006-01-01T00:00:00Z"));
    expect(fit.until).toEqual(new Date("2025-01-01T00:00:00Z"));
    expect(files.datums.find((d) => d.id === "smhi/2069")!.observed).toEqual({
      MHHW: 0.195,
      MHW: 0.197,
      MSL: 0.14,
      MTL: 0.155,
      MLW: 0.113,
      MLLW: 0.106,
    });
  });

  test("keeps only the source's stations", async () => {
    expect((await readSource("smhi", FIXTURES)).stations).toHaveLength(4);
    await expect(readSource("../smhi", FIXTURES)).rejects.toThrow(
      "not a Stillwell source",
    );
  });
});

describe("planImport", () => {
  test("writes every fit with constants, and reports the ones without", () => {
    const outcomes = planImport("smhi", files, context);
    expect(outcomes.map((o) => [o.id, o.status])).toEqual([
      ["smhi/2062", "unfitted"],
      ["smhi/2069", "saved"],
      ["smhi/2104", "saved"],
    ]);
    expect(outcomes[0]!.reason).toBe(
      "no year with half its hours final and scoreable",
    );
  });

  test("holds a fit whose station asks for a credit the source's doesn't give", () => {
    const stations = files.stations.map((s) =>
      s.id === "smhi/2104" ? { ...s, attribution: "SMHI; Port of Varberg" } : s,
    );
    const outcomes = planImport("smhi", { ...files, stations }, context);
    expect(outcomes[2]).toMatchObject({
      status: "held",
      reason:
        "its credit, SMHI; Port of Varberg, isn't one SOURCES lists for smhi",
    });
  });

  test("holds a fit whose station has no chart datum in Stillwell", () => {
    const stations = files.stations.map((s) =>
      s.id === "smhi/2104" ? { ...s, chart_datum: null } : s,
    );
    const outcomes = planImport("smhi", { ...files, stations }, context);
    expect(outcomes[2]).toMatchObject({
      status: "held",
      reason: "Stillwell gives its station no chart datum",
    });
    expect(outcomes[2]!.record).toBeUndefined();
  });

  test("takes the chart datum Stillwell chose, not this database's for the country", () => {
    const stations = files.stations.map((s) =>
      s.id === "smhi/2069" ? { ...s, chart_datum: "LAT" } : s,
    );
    const { record } = planImport("smhi", { ...files, stations }, context)[1]!;
    expect(record!.chart_datum).toBe("LAT");
  });

  test("takes an agency's chart datum at the height Stillwell carries", () => {
    const stations = files.stations.map((s) =>
      s.id === "smhi/2069"
        ? {
            ...s,
            chart_datum: "SKN",
            datums: { ...s.datums, SKN: 0.25 },
            datums_source: { ...s.datums_source, SKN: "computed" },
          }
        : s,
    );
    const { record } = planImport("smhi", { ...files, stations }, context)[1]!;
    expect(record!.chart_datum).toBe("SKN");
    expect(record!.datums!["SKN"]).toBe(-0.25);
    expect(validate({ id: "smhi/2069", ...record })).toBe(true);
  });

  test("holds a fit whose agency surface is far from its LAT", () => {
    const withSurface = (offset: number) =>
      planImport(
        "smhi",
        {
          ...files,
          stations: files.stations.map((s) =>
            s.id === "smhi/2069"
              ? {
                  ...s,
                  chart_datum: "SKN",
                  datums: { SKN: offset },
                  datums_source: { SKN: "source" },
                }
              : s,
          ),
        },
        context,
      )[1]!;
    const lat = withSurface(0).record!.datums!["LAT"]!;
    expect(withSurface(-(lat + 0.49)).status).toBe("saved");
    expect(withSurface(-(lat + 1.98))).toEqual({
      id: "smhi/2069",
      status: "held",
      reason: "its chart datum, SKN, is 1.98 m above the fit's LAT",
    });
    expect(withSurface(-(lat - 4.89)).reason).toBe(
      "its chart datum, SKN, is 4.89 m below the fit's LAT",
    );
  });

  test("holds a station without a chart datum before reading its datums", () => {
    const outcomes = planImport(
      "smhi",
      {
        ...files,
        stations: files.stations.map((s) =>
          s.id === "smhi/2069" ? { ...s, chart_datum: null } : s,
        ),
        datums: files.datums.map((d) =>
          d.id === "smhi/2069" ? { ...d, predicted: null } : d,
        ),
      },
      context,
    );
    expect(outcomes[1]).toEqual({
      id: "smhi/2069",
      status: "held",
      reason: "Stillwell gives its station no chart datum",
    });
  });

  test("refuses a chart datum the record's datums don't hold", () => {
    const withDatum = (chart_datum: string | undefined) => ({
      ...files,
      stations: files.stations.map((s) =>
        s.id === "smhi/2069" ? { ...s, chart_datum } : s,
      ) as typeof files.stations,
    });
    expect(() => planImport("smhi", withDatum("SKN"), context)).toThrow(
      "smhi/2069: its chart datum, SKN, isn't among its datums",
    );
    // Stillwell predicts TLT, China's datum, for every fit, and a Swedish
    // record doesn't keep it.
    expect(
      files.datums.find((d) => d.id === "smhi/2069")!.predicted,
    ).toHaveProperty("TLT");
    expect(() => planImport("smhi", withDatum("TLT"), context)).toThrow(
      "smhi/2069: its chart datum, TLT, isn't among its datums",
    );
    expect(() => planImport("smhi", withDatum(undefined), context)).toThrow(
      "stations.parquet has no chart_datum column",
    );
  });

  test("builds a record from a fit", () => {
    const { record } = planImport("smhi", files, context)[1]!;
    expect(validate({ id: "smhi/2069", ...record })).toBe(true);
    // Disclaimers warn of a problem with a record, and a fit has none to give.
    expect(record).not.toHaveProperty("disclaimers");
    expect(record).toMatchObject({
      name: "Stockholm-Skeppsholmen",
      country_code: "SE",
      latitude: 59.3242,
      longitude: 18.0817,
      type: "reference",
      source: {
        name: "Swedish Meteorological and Hydrological Institute",
        id: "2069",
        published_harmonics: false,
        stillwell: {
          series: "smhi/2069",
          same_as: [
            "cmems/Stockholm",
            "gesla/stockholm-2069-swe-smhi",
            "gesla/stockholm-826-swe-uhslc_fd",
            "gesla/stockholm-826a-swe-uhslc_rq",
            "gesla/stockholm-sto-swe-cmems",
            "uhslc/826",
          ],
          version: "a3e422d923052620",
          engine: "@slackwater/engine@1.0.0-beta.17",
          node_corrections: "schureman",
          hours: 166091,
          years: 19,
          held_out: { year: 2025, hours: 8690 },
        },
      },
      license: { type: "cc-by-4.0", commercial_use: true },
      epoch: { start: "2006-01-01", end: "2024-12-31" },
      datums_source: "observed",
      datum_frame: "gauge",
      datum_epoch: { start: "2007-06-01", end: "2019-05-31" },
      datum_coverage: {
        months: 144,
        observed_hours: 104834,
        inferred_hours: 358,
      },
      // What the stored constants predict, not the observed 0.197 less 0.113.
      harmonic_mean_range: 0.026,
      chart_datum: "MSL",
    });
    // Stillwell predicts HAT 0.287, LAT 0.005, MHWS 0.16 and MLWS 0.132 about
    // the fit's mean level of 0.146; the observed MSL is 0.14.
    expect(record!.datums).toEqual({
      HAT: 0.281,
      LAT: -0.001,
      MHWS: 0.154,
      MLWS: 0.126,
      MHHW: 0.195,
      MHW: 0.197,
      MSL: 0.14,
      MTL: 0.155,
      MLW: 0.113,
      MLLW: 0.106,
    });
  });

  test("stores kept constituents at 1 mm and 0.01°, without those under 0.5 mm", () => {
    const { record } = planImport("smhi", files, context)[1]!;
    const stored = record!.harmonic_constituents;
    // 28 kept, 8 of them under 0.5 mm.
    expect(stored).toHaveLength(20);
    expect(stored.find((c) => c.name === "M2")).toEqual({
      name: "M2",
      amplitude: 0.011,
      phase: 177.48,
    });
    expect(stored.every((c) => c.amplitude >= 0.001)).toBe(true);
  });

  test("refuses a source whose fits name a family its metadata doesn't", () => {
    expect(() =>
      planImport("smhi", files, { ...context, nodeCorrections: "iho" }),
    ).toThrow("fits name nodal corrections schureman");
    const mixed = {
      ...files,
      fits: files.fits.map((f) =>
        f.id === "smhi/2104" ? { ...f, node_corrections: "foreman" } : f,
      ),
    };
    expect(() => planImport("smhi", mixed, context)).toThrow(
      "fits name nodal corrections schureman, foreman",
    );
  });

  test("refuses a fit from a newer engine than the database builds with", () => {
    expect(() =>
      planImport("smhi", files, { ...context, engine: "1.0.0-beta.16" }),
    ).toThrow(
      "fitted with @slackwater/engine@1.0.0-beta.17, and this database builds with 1.0.0-beta.16",
    );
    expect(() =>
      planImport("smhi", files, { ...context, engine: "1.0.0" }),
    ).not.toThrow();
  });

  test("refuses a fit whose station or datums are missing", () => {
    expect(() =>
      planImport(
        "smhi",
        {
          ...files,
          stations: files.stations.filter((s) => s.id !== "smhi/2069"),
        },
        context,
      ),
    ).toThrow("smhi/2069: no row in stations.parquet");
    expect(() => planImport("smhi", { ...files, datums: [] }, context)).toThrow(
      "smhi/2069: no row in datums.parquet",
    );
  });

  test("refuses a fit whose window is reversed or whose hours aren't numbers", () => {
    const withFit = (fields: object) => ({
      ...files,
      fits: files.fits.map((fit) =>
        fit.id === "smhi/2069" ? { ...fit, ...fields } : fit,
      ),
    });
    const { since, until } = files.fits.find((f) => f.id === "smhi/2069")!;
    for (const fields of [
      { since: until, until: since },
      { hours: NaN },
      { years: Infinity },
    ])
      expect(() => planImport("smhi", withFit(fields), context)).toThrow(
        "smhi/2069: its window or its hours aren't in order",
      );
  });

  test("refuses an empty or doubled inventory", () => {
    expect(() => planImport("smhi", { ...files, fits: [] }, context)).toThrow(
      "smhi: no fit rows",
    );
    expect(() =>
      planImport(
        "smhi",
        { ...files, datums: [...files.datums, ...files.datums] },
        context,
      ),
    ).toThrow("two datum rows");
    expect(() => planImport("nowhere", files, context)).toThrow(
      "not a source this importer writes",
    );
  });

  test("refuses a source id that couldn't name a data file", () => {
    const stations = files.stations.map((s) =>
      s.id === "smhi/2069" ? { ...s, source_id: "20/69" } : s,
    );
    expect(() => planImport("smhi", { ...files, stations }, context)).toThrow(
      "its source id can't name a data file",
    );
  });
});
