import { describe, expect, test } from "vitest";
import { resolve, storedConstituents } from "../constituents.ts";
import type { ConstituentRow } from "../store.ts";

const row = (fields: Partial<ConstituentRow>): ConstituentRow => ({
  id: "smhi/1",
  version: "v",
  name: "M2",
  rank: 1,
  doodson: [2, 0, 0, 0, 0, 0, 0],
  speed: 28.9841042,
  kept: true,
  inferred: false,
  reason: null,
  amplitude_m: 0.5,
  phase_deg: 10,
  ...fields,
});

describe("resolve", () => {
  test("accepts a name on the line the row describes", () => {
    expect(resolve(row({}))).toBe("M2");
    // M1 and NO1 share a frequency; Stillwell fits the line as M1.
    expect(
      resolve(
        row({ name: "M1", doodson: [1, 0, 0, 1, 0, 0, -1], speed: 14.4966939 }),
      ),
    ).toBe("M1");
  });

  test("refuses a name the engine doesn't define", () => {
    expect(() => resolve(row({ name: "XYZ9" }))).toThrow(
      "no definition for XYZ9",
    );
    expect(() => resolve(row({ name: "constructor" }))).toThrow(
      "no definition for constructor",
    );
  });

  test("refuses a name whose line differs from the row's", () => {
    expect(() => resolve(row({ speed: 30 }))).toThrow("fitted at 30°/h");
    expect(() => resolve(row({ doodson: [2, 0, 0, 0, 0, 0, 2] }))).toThrow(
      "fitted with Doodson numbers 2 0 0 0 0 0 2",
    );
  });
});

describe("storedConstituents", () => {
  test("keeps kept rows in rank order at the stored precision", () => {
    expect(
      storedConstituents("smhi", [
        row({
          name: "S2",
          rank: 2,
          doodson: [2, 2, -2, 0, 0, 0, 0],
          speed: 30,
          amplitude_m: 0.12345,
          phase_deg: -0.004,
        }),
        row({ amplitude_m: 0.0105481, phase_deg: 177.47713 }),
        row({ name: "N2", rank: 3, kept: false, reason: "snr" }),
      ]),
    ).toEqual([
      { name: "M2", amplitude: 0.011, phase: 177.48 },
      { name: "S2", amplitude: 0.123, phase: 0 },
    ]);
  });

  test("leaves out a kept constituent that rounds to no amplitude", () => {
    expect(storedConstituents("smhi", [row({ amplitude_m: 0.00049 })])).toEqual(
      [],
    );
    expect(
      storedConstituents("smhi", [row({ amplitude_m: 0.0005 })]),
    ).toHaveLength(1);
  });

  test("refuses a kept row without constants, or a line kept twice", () => {
    expect(() =>
      storedConstituents("smhi", [row({ amplitude_m: null })]),
    ).toThrow("kept M2 has no usable constants");
    for (const amplitude_m of [NaN, Infinity, -0.1])
      expect(() => storedConstituents("smhi", [row({ amplitude_m })])).toThrow(
        "no usable constants",
      );
    expect(() => storedConstituents("smhi", [row({ phase_deg: NaN })])).toThrow(
      "no usable constants",
    );
    expect(() => storedConstituents("smhi", [row({}), row({})])).toThrow(
      "two kept constituents resolve to M2",
    );
    expect(() => storedConstituents("nowhere", [row({})])).toThrow(
      "no stored precision",
    );
  });
});
