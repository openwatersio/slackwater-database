import { DATUM_EPOCH } from "@slackwater/datums";
import { describe, expect, test } from "vitest";
import { chartDatumHeight, fitDatums, fitLicense } from "../record.ts";
import type { DatumRow } from "../store.ts";

const predicted = {
  HAT: 0.9,
  LAT: -0.8,
  MHWS: 0.6,
  MLWS: -0.6,
  MHHW: 0.55,
  MHW: 0.5,
  MSL: 0.01,
  MTL: 0,
  MLW: -0.5,
  MLLW: -0.55,
};
const datumRow = (fields: Partial<DatumRow>): DatumRow => ({
  id: "smhi/1",
  version: "v",
  fitted: new Date("2026-12-01T00:00:00Z"),
  reason: null,
  since: new Date("2010-01-01T00:00:00Z"),
  until: new Date("2020-01-01T00:00:00Z"),
  months: 120,
  observed_hours: 87000,
  inferred_hours: 12,
  observed: {
    MHHW: 0.6,
    MHW: 0.55,
    MSL: 0.02,
    MTL: 0.01,
    MLW: -0.53,
    MLLW: -0.58,
  },
  predicted_since: DATUM_EPOCH.start,
  predicted_until: DATUM_EPOCH.end,
  predicted,
  package: "@slackwater/datums@0.1.0-beta.1",
  ...fields,
});

describe("fitDatums", () => {
  test("takes means from observations and extremes from the prediction", () => {
    expect(fitDatums(datumRow({}))).toMatchObject({
      // The extremes move by observed MSL 0.02 less predicted MSL 0.01.
      datums: {
        HAT: 0.91,
        LAT: -0.79,
        MHWS: 0.61,
        MLWS: -0.59,
        MHHW: 0.6,
        MHW: 0.55,
        MSL: 0.02,
        MTL: 0.01,
        MLW: -0.53,
        MLLW: -0.58,
      },
      datums_source: "observed",
      datum_epoch: { start: "2010-01-01", end: "2019-12-31" },
    });
  });

  test("takes the predicted family where no datums were observed", () => {
    const result = fitDatums(
      datumRow({
        reason: "no whole year of complete months with a high and a low water",
        observed: null,
        since: null,
        until: null,
        months: null,
      }),
    );
    expect(result.datums).toEqual(predicted);
    expect(result.datums_source).toBe("harmonic");
    expect(result.datum_epoch).toBeUndefined();
  });

  test("keeps the observed means alone where Stillwell predicts no datums", () => {
    const result = fitDatums(
      datumRow({
        predicted: null,
        predicted_since: null,
        predicted_until: null,
      }),
    );
    expect(result.datums).toEqual(datumRow({}).observed);
    expect(result.datums_source).toBe("observed");
  });

  test("gives no datums where Stillwell has neither family", () => {
    expect(
      fitDatums(
        datumRow({
          reason:
            "no whole year of complete months with a high and a low water",
          observed: null,
          since: null,
          until: null,
          months: null,
          predicted: null,
          predicted_since: null,
          predicted_until: null,
        }),
      ),
    ).toEqual({});
  });

  test("refuses datums predicted over another epoch", () => {
    expect(() =>
      fitDatums(
        datumRow({ predicted_since: new Date("2000-01-01T00:00:00Z") }),
      ),
    ).toThrow("not this database's datum epoch");
  });

  test("refuses predicted datums that aren't numbers", () => {
    expect(() =>
      fitDatums(
        datumRow({
          predicted: { ...predicted, MLW: null as unknown as number },
        }),
      ),
    ).toThrow("predicted datums without a finite MLW");
    expect(() => fitDatums(datumRow({ predicted: {} }))).toThrow(
      "predicted datums without a finite MHHW",
    );
  });

  test("refuses a row with neither observed datums nor a reason", () => {
    expect(() => fitDatums(datumRow({ observed: null }))).toThrow(
      "observed datums without",
    );
  });

  test("refuses observed datums whose coverage isn't a number", () => {
    for (const field of ["months", "observed_hours", "inferred_hours"])
      expect(() => fitDatums(datumRow({ [field]: NaN }))).toThrow(
        "observed datums without their window",
      );
  });

  test("keeps the observed means a row has, and refuses one without MSL", () => {
    const observed = { MHW: 0.55, MSL: 0.02, MTL: 0.01, MLW: -0.53 };
    const { datums } = fitDatums(datumRow({ observed }));
    expect(datums).toMatchObject(observed);
    expect(datums).not.toHaveProperty("MHHW");
    expect(datums).toHaveProperty("LAT");
    expect(() =>
      fitDatums(datumRow({ observed: { MHW: 0.5, MLW: -0.5 } })),
    ).toThrow("observed datums without MSL");
  });
});

describe("fitLicense", () => {
  const station = { id: "smhi/1", license: "CC-BY-4.0", commercial_use: true };

  test("maps Stillwell's license id onto the database's", () => {
    expect(fitLicense(station)).toMatchObject({
      type: "cc-by-4.0",
      commercial_use: true,
      url: "https://creativecommons.org/licenses/by/4.0/",
    });
  });

  test("refuses a license with no mapping", () => {
    expect(() => fitLicense({ ...station, license: "OGL-UK-3.0" })).toThrow(
      "no mapping for Stillwell license OGL-UK-3.0",
    );
    expect(() => fitLicense({ ...station, license: null })).toThrow(
      "no mapping",
    );
  });

  test("refuses a commercial-use flag its license contradicts", () => {
    expect(() => fitLicense({ ...station, commercial_use: false })).toThrow(
      "commercial_use is false under CC-BY-4.0",
    );
  });
});

describe("fitLicense, under terms that ask nothing", () => {
  test("takes Stillwell's own license over Data licence Germany, Zero", () => {
    const license = fitLicense({
      id: "pegelonline/1",
      license: "DL-DE-ZERO-2.0",
      commercial_use: true,
    });
    expect(license.type).toBe("cc-by-4.0");
    expect(license).not.toHaveProperty("notes");
  });
});

describe("chartDatumHeight", () => {
  const station = {
    id: "pegelonline/1",
    chart_datum: "SKN",
    datum: "PNP",
    datums: { NHN: -5.06, SKN: -2.77, MSL: -5.381 },
    datums_source: { NHN: "source", SKN: "computed", MSL: "computed" },
  };

  test("is the negative of Stillwell's offset from the station's zero", () => {
    expect(chartDatumHeight(station)).toBe(2.77);
  });

  test("is zero where the station's levels are on its chart datum", () => {
    expect(chartDatumHeight({ ...station, datum: "SKN", datums: {} })).toBe(0);
    expect(
      Object.is(chartDatumHeight({ ...station, datums: { SKN: 0 } }), 0),
    ).toBe(true);
  });

  test("is undefined where Stillwell carries no offset", () => {
    expect(chartDatumHeight({ ...station, datums: { NHN: -5 } })).toBe(
      undefined,
    );
    expect(chartDatumHeight({ ...station, datums: null })).toBe(undefined);
    expect(chartDatumHeight({ ...station, chart_datum: null })).toBe(undefined);
  });

  test("refuses an offset Stillwell took from this database", () => {
    expect(() =>
      chartDatumHeight({
        ...station,
        datums_source: { SKN: "slackwater-database" },
      }),
    ).toThrow("its offset to SKN comes from slackwater-database");
    expect(() => chartDatumHeight({ ...station, datums_source: null })).toThrow(
      "its offset to SKN comes from nowhere Stillwell names",
    );
  });

  test("refuses an offset that isn't a number", () => {
    expect(() =>
      chartDatumHeight({ ...station, datums: { SKN: NaN } }),
    ).toThrow("its offset to SKN isn't a number");
  });
});
