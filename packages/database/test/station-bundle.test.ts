import { describe, test, expect } from "vitest";
import { loadStations } from "../src/index.js";
import iwls from "../../../metadata/chs-live.json" with { type: "json" };
import chsCodes from "../../../metadata/chs-station-codes.json" with { type: "json" };
import stillwell from "../../../metadata/stillwell-gauges.json" with { type: "json" };

const {
  datums,
  accepted: stations,
  byId,
  all: allStations,
  qualityMap,
} = await loadStations();

describe("station metadata", () => {
  test("every station has an id and finite coordinates", () => {
    for (const s of allStations) {
      // Provider ids are source-prefixed; registry-only stations use their
      // registry key. Anything else means a non-station file slipped in.
      expect(s.id, `station ${s.id}`).toMatch(/^([^/]+\/.+|[a-z0-9-]+)$/);
      expect(Number.isFinite(s.latitude), `latitude of ${s.id}`).toBe(true);
      expect(Number.isFinite(s.longitude), `longitude of ${s.id}`).toBe(true);
    }
  });
});

describe("datums export", () => {
  test("TICON records expose their stored vertical frame independently of MSL", () => {
    const records = allStations.filter((s) => s.id.startsWith("ticon/"));
    expect(records.length).toBeGreaterThan(1000);
    expect(records.some((s) => s.datum_frame === "gauge")).toBe(true);
    expect(records.some((s) => s.datum_frame === "constituent")).toBe(true);
    expect(records.filter((s) => !s.datum_frame).map((s) => s.id)).toEqual([]);
    for (const s of records.filter((s) => s.datum_frame === "constituent")) {
      expect(s.datums_source, s.id).toBe("harmonic");
      expect(s.datums["MSL"], s.id).toBe(0);
    }
  });
  test("is the set of datum keys present in the database", () => {
    expect(datums).toContain("MLLW");
    expect(datums).toContain("MSL");
    expect(datums.length).toBeGreaterThan(10);

    // Every datum key on a reference station is covered by the export.
    const ref = stations.find(
      (s) => s.type === "reference" && Object.keys(s.datums).length > 0,
    )!;
    for (const key of Object.keys(ref.datums)) expect(datums).toContain(key);
  });
});

describe("qualityMap", () => {
  test("records keep their station id, like the station files list them", () => {
    const station = stations.find(({ quality }) => quality)!;
    expect(qualityMap.get(station.id)?.id).toBe(station.id);
    expect(station.quality?.id).toBe(station.id);
  });
});

describe("identity fields", () => {
  test("absent optional fields are undefined, not FlatBuffers null", () => {
    const nullish = allStations.filter(
      (s) =>
        s.disclaimers === null ||
        s.locality === null ||
        s.region === null ||
        s.region_code === null ||
        s.context === null ||
        s.cities === null ||
        s.chart_datum === null,
    );
    expect(nullish.map((s) => s.id)).toEqual([]);
  });

  test("every station has structured country identity", () => {
    expect(
      allStations.filter(
        (station) =>
          !station.country || !/^[A-Z]{2}$/.test(station.country_code),
      ),
    ).toEqual([]);
  });

  test("every station retains source and license provenance", () => {
    expect(
      allStations.filter((station) => !station.source || !station.license),
    ).toEqual([]);
  });

  test("the shipped catalogue exposes both station kinds eagerly", () => {
    expect(allStations.some((station) => station.kind === "tide")).toBe(true);
    expect(allStations.some((station) => station.kind === "current")).toBe(
      true,
    );
    expect(
      allStations.find((station) => station.kind === "current")?.current,
    ).toBeDefined();
  });
});

describe("lazily loaded station data", () => {
  test("reference stations resolve their own harmonics and datums", () => {
    const ref = stations.find(
      (s) => s.type === "reference" && s.harmonic_constituents.length > 0,
    )!;
    expect(ref.harmonic_constituents[0]).toHaveProperty("amplitude");
    expect(Object.keys(ref.datums).length).toBeGreaterThan(0);
  });

  test("a reference station's bounds are its LAT and HAT above its chart datum", () => {
    const ref = stations.find(
      (s) =>
        s.type === "reference" &&
        s.datums["LAT"] !== undefined &&
        s.datums["HAT"] !== undefined,
    )!;
    const zero = ref.datums[ref.chart_datum!]!;
    expect(ref.astronomical_bounds).toEqual({
      lat: ref.datums["LAT"]! - zero,
      hat: ref.datums["HAT"]! - zero,
    });
  });

  test("a subordinate's bounds are its reference's, reduced through the height offsets", () => {
    for (const type of ["ratio", "fixed"] as const) {
      const sub = allStations.find(
        (s) =>
          s.offsets?.height.type === type &&
          byId(s.offsets.reference)?.astronomical_bounds,
      );
      expect(sub, `no subordinate with ${type} height offsets`).toBeDefined();
      const ref = byId(sub!.offsets!.reference)!.astronomical_bounds!;
      const { high, low } = sub!.offsets!.height;
      expect(sub!.astronomical_bounds).toEqual(
        type === "ratio"
          ? { lat: ref.lat * low, hat: ref.hat * high }
          : { lat: ref.lat + low, hat: ref.hat + high },
      );
    }
  });

  test("no subordinate is left without bounds its reference could supply", () => {
    const missing = allStations.filter(
      (s) =>
        s.type === "subordinate" &&
        s.offsets &&
        byId(s.offsets.reference)?.astronomical_bounds &&
        !s.astronomical_bounds,
    );
    expect(missing.map((s) => s.id)).toEqual([]);
  });

  test("subordinate stations inherit harmonics, datums, and epoch from their reference", () => {
    const sub = allStations.find(
      (s) =>
        s.type === "subordinate" &&
        s.offsets &&
        byId(s.offsets.reference)?.epoch,
    )!;
    const ref = byId(sub.offsets!.reference)!;
    expect(sub.harmonic_constituents).toEqual(ref.harmonic_constituents);
    expect(sub.datums).toEqual(ref.datums);
    expect(sub.epoch).toBeDefined();
    expect(sub.epoch).toEqual(ref.epoch);
    expect(sub.datums_source).toEqual(ref.datums_source);
    expect(sub.datum_frame).toEqual(ref.datum_frame);
  });
});

describe("live observation metadata", () => {
  test("the canonical CHS key and the legacy lookup share the live record", () => {
    const victoria = byId("chs/07120");
    expect(victoria).toMatchObject({
      id: "chs/07120",
      legacy_id: "chs-victoria",
      chs_station_code: "07120",
      chs_live: {
        available: iwls.ports["07120"],
        checked_at: iwls.checked_at,
      },
    });
    expect(byId("chs-victoria")).toBe(victoria);
    const malibu = byId("slackwater/1-malibu");
    expect(malibu?.id).toBe("slackwater/1-malibu");
    expect(byId("chs-malibu-rapids")).toBe(malibu);
    expect(malibu?.current?.derived?.reference).toBe("chs/07795");
  });

  test("publishes the verified CHS cross-references with links to the station pages", () => {
    const codes = allStations.filter(
      ({ chs_station_code }) => chs_station_code !== undefined,
    );
    expect(codes.map(({ id }) => id)).toEqual(
      allStations
        .filter(
          (station) =>
            station.source?.name === "Canadian Hydrographic Service" &&
            !station.current?.derived,
        )
        .map(({ id }) => id),
    );
    expect(
      Object.fromEntries(
        codes.map((s) => [s.legacy_id ?? s.id, s.chs_station_code]),
      ),
    ).toEqual(chsCodes.stations);
    expect(
      new Set(codes.map((s) => `${s.kind}/${s.chs_station_code}`)).size,
    ).toBe(codes.length);
    for (const station of codes) {
      expect(station.chs_station_code).toMatch(/^\d{5}$/);
      expect(station.source?.url).toBe(
        `${chsCodes.source}/${station.chs_station_code}${station.kind === "current" ? "/currents" : ""}`,
      );
    }
    expect(byId("chs-victoria")?.chs_station_code).toBe("07120");
    expect(byId("chs-arran-rapids")?.chs_station_code).toBe("08064");
    for (const code of ["07279", "07786"] as const) {
      expect(byId(`chs/${code}`)?.chs_station_code).toBe(code);
    }
    expect(byId("chs-malibu-rapids")).not.toHaveProperty("chs_station_code");
  });

  test("ships Stillwell links on the matching chart datum and CHS results only on the checked ports", () => {
    const gauges: Readonly<Record<string, { gauge: string; datum: string }>> =
      stillwell.gauges;
    const linked = allStations.filter((station) => station.stillwell_gauge);
    expect(linked.length).toBeGreaterThan(0);
    for (const station of linked) {
      const gauge = gauges[station.id]!;
      expect(station).toMatchObject({
        kind: "tide",
        type: "reference",
        stillwell_gauge: gauge.gauge,
        chart_datum: gauge.datum,
      });
      expect(Number.isFinite(station.datums[gauge.datum])).toBe(true);
      expect(Number.isFinite(station.datums["MSL"])).toBe(true);
    }
    expect(byId("noaa/9447130")?.stillwell_gauge).toBe(
      gauges["noaa/9447130"]?.gauge,
    );
    expect(Object.keys(iwls.ports).length).toBeGreaterThan(10);
    expect(
      Object.fromEntries(
        allStations.flatMap(({ chs_station_code, chs_live }) =>
          chs_live ? [[chs_station_code, chs_live]] : [],
        ),
      ),
    ).toEqual(
      Object.fromEntries(
        Object.entries(iwls.ports).map(([id, available]) => [
          id,
          { available, checked_at: iwls.checked_at },
        ]),
      ),
    );
  });
});
