// Builds the .tcdb fixture the Swift and Kotlin tests read, through the same
// buildDatabase the shipped file comes from — so the tests exercise real
// builder output, not bytes frozen in git. Run by pretest; the output is
// git-ignored. Imports the builder source, which needs the root's generated
// FlatBuffers code — pretest runs the root `generate` first.

import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDatabase } from "../../database/src/database/reader.ts";
import { buildDatabase } from "../../database/src/database/builder.ts";
import { FORMAT_VERSION } from "../../database/src/database/format.ts";
import type { StationInput } from "../../database/src/types.ts";
import { databaseConstituents } from "../../stations/constituent-definitions.ts";

// Every station carries full identity: the builder requires name, timezone,
// continent, country, an ISO country code, source, and license on each record.
const identity = {
  timezone: "America/Los_Angeles",
  continent: "Americas",
  country: "United States",
  country_code: "US",
  source: {
    name: "Test Source",
    id: "9447130",
    published_harmonics: true,
    url: "https://example.com/9447130",
  },
  license: {
    type: "public domain",
    commercial_use: true,
    url: "https://example.com/license",
  },
};

const stations: StationInput[] = [
  {
    ...identity,
    id: "test/current",
    name: "A current",
    latitude: 48.1,
    longitude: -122.8,
    current: {
      flood_direction: 90,
      ebb_direction: 270,
      mean_flow: 0.4,
      minor_constituents: [
        { name: "Q1", amplitude: 0.001, phase: 12.3 },
        { name: "K1", amplitude: 0, phase: 45.6 },
      ],
      minor_mean_flow: 0,
      azimuth: 0,
      tide_reference: "test/reference",
      offsets: {
        reference: "test/reference",
        slack_before_flood: -30,
        flood_time: 0,
        flood_speed_ratio: 0.8,
      },
    },
  },
  {
    // A harmonic record whose cross-axis flow is most of its along-axis flow.
    ...identity,
    id: "test/vector-rotary",
    name: "A rotary current",
    latitude: 48.15,
    longitude: -122.85,
    harmonic_constituents: [{ name: "M2", amplitude: 1, phase: 0 }],
    current: {
      flood_direction: 90,
      ebb_direction: 270,
      mean_flow: 0,
      minor_constituents: [{ name: "M2", amplitude: 0.9, phase: 90 }],
      minor_mean_flow: 0,
      azimuth: 90,
      rotary: true,
    },
  },
  {
    // The three chs_fit gates sort last so the index-based assertions above hold.
    ...identity,
    id: "test/zfit-bounded",
    name: "A bounded gate",
    latitude: 48.2,
    longitude: -122.9,
    current: {
      flood_direction: 90,
      chs_fit: {
        tier: "bounded",
        days: 210,
        slack_bound_minutes: 40,
        provisional_slack_minutes: 45,
        evidence: "fit-2026-10-22-8f85912-r2",
      },
    },
  },
  {
    ...identity,
    id: "test/zfit-online",
    name: "An online gate",
    latitude: 48.3,
    longitude: -123.0,
    current: {
      flood_direction: 90,
      chs_fit: {
        tier: "online",
        miss: { clause: "slack_median", value: null, near_bar: true },
        miss_context: "rapids",
        evidence: "fit-2026-10-22-8f85912-r2",
      },
    },
  },
  {
    ...identity,
    id: "test/reference",
    name: "Reference",
    latitude: 47.6,
    longitude: -122.3,
    region: "WA",
    region_code: "US-WA",
    locality: "Seattle",
    context: "Seattle, WA",
    context_derived: false,
    cities: ["Seattle"],
    type: "reference",
    chart_datum: "MLLW",
    stillwell_gauge: "coops/9447130",
    chs_station_code: "07120",
    legacy_id: "chs-test-legacy",
    chs_live: { available: false, checked_at: "2026-12-06T12:00:00.000Z" },
    datums_source: "observed",
    datum_frame: "gauge",
    datum_coverage: { months: 24, observed_hours: 17520, inferred_hours: 24 },
    epoch: { start: "2007-01-01", end: "2026-01-01" },
    datum_epoch: { start: "2020-01-01", end: "2021-12-31" },
    aliases: ["elliott bay", "seattle"],
    disclaimers: "Dries out at low water.",
    harmonic_constituents: [
      { name: "M2", amplitude: 1.063, phase: 10.8 },
      { name: "S2", amplitude: 0.268, phase: 25.2 },
    ],
    datums: { MLLW: 2.419, MSL: 4.443, LAT: 1.8, HAT: 6.1 },
    quality: {
      id: "test/reference",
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
    id: "test/subordinate",
    name: "Subordinate",
    type: "subordinate",
    latitude: 47.7,
    longitude: -122.5,
    // Subordinates carry a chart datum of their own but no datums; the values
    // come from the reference.
    chart_datum: "MLLW",
    stillwell_gauge: "coops/9447130",
    chs_live: { available: false, checked_at: "2026-12-06T12:00:00.000Z" },
    offsets: {
      reference: "test/reference",
      time: { high: 12, low: -6 },
      height: { high: 1.1, low: 0.9, type: "ratio" },
    },
    quality: {
      id: "test/subordinate",
      accepted: false,
      score: 0,
      reason: "duplicate",
      redundant: "test/reference",
    },
  },
  {
    // Sorts after test/subordinate so the id-ordered assertions above it hold.
    ...identity,
    id: "test/subordinate-fixed",
    name: "Subordinate with fixed offsets",
    type: "subordinate",
    latitude: 47.8,
    longitude: -122.6,
    offsets: {
      reference: "test/reference",
      time: { high: 20, low: 10 },
      height: { high: 0.3, low: -0.2, type: "fixed" },
    },
  },
];

// A tier byte past the last one this reader knows: built as final, then patched
// to raw 3 below, since the builder only writes known tiers.
stations.push({
  ...identity,
  id: "test/zfit-unknown",
  name: "An unknown-tier gate",
  latitude: 48.4,
  longitude: -123.1,
  current: {
    flood_direction: 90,
    chs_fit: {
      tier: "final",
      days: 210,
      evidence: "fit-2026-10-22-8f85912-r2",
    },
  },
});

// The test source redefines S2 with a 90° phase constant and uses Schureman's
// nodal corrections, so the readers see a source's own definitions.
const S2_OVERRIDE = {
  name: "S2",
  speed: 30,
  coefficients: [2, 2, -2, 0, 0, 0, 1] as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ],
};
const bytes = buildDatabase(stations, {
  credits: new Map([["Test Source", null]]),
  constituents: databaseConstituents(stations, (name) => ({
    name,
    authoritative: false,
    credit: null,
    node_corrections: "schureman",
    constituent_definitions: [S2_OVERRIDE],
  })),
  version: "0.0.0-fixture",
  routes: {
    tide: [
      {
        slug: "reference",
        station_ids: ["test/reference"],
        former_paths: ["old-reference"],
      },
    ],
    current: [{ slug: "a-current", station_ids: ["test/current"] }],
  },
});
// The Swift and Kotlin tests compare this with their own newest version, so a
// FORMAT_VERSION bump that the builder never writes, or that misses them, fails.
if (openDatabase(bytes).formatVersion() !== FORMAT_VERSION)
  throw new Error(
    `the fixture is format version ${openDatabase(bytes).formatVersion()}, not FORMAT_VERSION ${FORMAT_VERSION}`,
  );
const unknownFit = openDatabase(bytes);
for (let i = 0; i < unknownFit.stationsLength(); i++) {
  const station = unknownFit.stations(i)!;
  if (station.id() !== "test/zfit-unknown") continue;
  const fit = station.current()!.chsFit()!;
  bytes[fit.bb_pos + fit.bb!.__offset(fit.bb_pos, 4)] = 3;
}
// The Kotlin reader's pretest passes its own path; a relative one resolves
// against the directory npm runs the script from.
const out =
  process.argv[2] ??
  join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "Tests",
    "SlackwaterDatabaseTests",
    "fixture.tcdb",
  );
writeFileSync(out, bytes);
console.log(`generated ${out}: ${bytes.length} bytes`);

// The reference and its subordinate again, from a source with Foreman's nodal
// corrections, which take the reference's latitude.
const foremanStations = stations.filter((s) =>
  ["test/reference", "test/subordinate"].includes(s.id),
);
const foreman = buildDatabase(foremanStations, {
  credits: new Map([["Test Source", null]]),
  constituents: databaseConstituents(foremanStations, (name) => ({
    name,
    authoritative: false,
    credit: null,
    node_corrections: "foreman",
  })),
  version: "0.0.0-fixture",
});
const foremanOut = out.replace(/\.tcdb$/, "-foreman.tcdb");
writeFileSync(foremanOut, foreman);
console.log(`generated ${foremanOut}: ${foreman.length} bytes`);
