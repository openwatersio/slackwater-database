import { expect, test } from "vitest";
import {
  administrativeRegion,
  reviewedIds,
} from "../src/administrative-region.js";
import { loadStations } from "../src/load-stations.js";

const db = await loadStations();
const roscoff = db.byId("ticon/roscoff-54-fra-refmar")!;

test("reviews every source, including relays, when the catalogue changes", () => {
  const covered = db.all.filter((s) =>
    ["DE", "FR", "ES"].includes(s.country_code ?? ""),
  );
  const missing = covered
    .filter((s) => !administrativeRegion(s))
    .map((s) => s.id)
    .sort();
  expect(missing).toEqual([
    "ticon/dumont_d_urville-108-fra-refmar",
    "ticon/dumontdurvilletg_60minute-dum-fra-cmems",
  ]);
  expect(reviewedIds.length).toBe(covered.length - missing.length);
});

test.each([
  ["scharhrn-9510060-deu-wsv", "DE-HH", "Hamburg"],
  ["stadersand-5970013-deu-wsv", "DE-NI", "Niedersachsen"],
  ["alborantg-alb-esp-cmems", "ES-AN", "Andalucía"],
  ["alicante_i-ali-esp-da_mm", "ES-VC", "Comunidad Valenciana"],
  ["roscoff-54-fra-refmar", "FR-BRE", "Bretagne"],
  ["deshaiestg_60minute-des-fra-cmems", "FR-971", "Guadeloupe"],
])("returns reviewed geography for %s", (id, code, local) => {
  expect(administrativeRegion(db.byId("ticon/" + id)!)).toMatchObject({
    code,
    local,
  });
});

test("rejects moved or conflicting records and protects shared labels", () => {
  const result = administrativeRegion(roscoff)!;
  expect(Object.isFrozen(result)).toBe(true);
  expect(administrativeRegion({ ...roscoff, longitude: 0 })).toBeUndefined();
  expect(
    administrativeRegion({ ...roscoff, country_code: "GB" }),
  ).toBeUndefined();
  expect(
    administrativeRegion({ ...roscoff, region_code: "FR-NOR" }),
  ).toBeUndefined();
  expect(administrativeRegion({ ...roscoff, region_code: "FR-BRE" })).toEqual(
    result,
  );
  expect(roscoff.region_code).toBeUndefined();
  expect(db.stationRouteBySlug("tide", "roscoff")?.path).toBe(
    "/tides/fr/roscoff/",
  );
});

test("Tubuai uses SHOM's location and keeps old links", () => {
  const station = db.byId("ticon/tubuai-113-fra-refmar")!;
  expect(station).toMatchObject({
    latitude: -23.341768,
    longitude: -149.475536,
    timezone: "Pacific/Tahiti",
  });
  expect(administrativeRegion(station)?.code).toBe("FR-PF");
  expect(
    administrativeRegion({ ...station, longitude: station.latitude }),
  ).toBeUndefined();
  expect(db.stationRouteBySlug("tide", "tubuai")?.formerPaths).toContain(
    "/tides/fr/tubuai-ticon-tubuai-456-fra-uhslc-fd/",
  );
});

test("Fontvieille is in Monaco and preserves its former French link", () => {
  expect(db.byId("ticon/monaco_fontvieille-22-fra-refmar")?.country_code).toBe(
    "MC",
  );
  expect(db.stationRouteBySlug("tide", "monaco-fontvieille")).toMatchObject({
    path: "/tides/mc/monaco-fontvieille/",
    formerPaths: ["/tides/fr/monaco-fontvieille/"],
  });
});
