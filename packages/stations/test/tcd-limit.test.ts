import { expect, test } from "vitest";
import { tcdConstituents } from "../tcd-limit.ts";

const STATIONS = [
  {
    type: "reference",
    harmonic_constituents: [
      { name: "M2", amplitude: 1 },
      { name: "SA", amplitude: 0.1 },
      { name: "S2", amplitude: 0 },
      { name: "N2", amplitude: 0.004 },
    ],
  },
  {
    type: "reference",
    harmonic_constituents: [
      { name: "Sa", amplitude: 0.2 },
      { name: "O1", amplitude: 0.004 },
    ],
  },
  {
    type: "reference",
    quality: { accepted: false },
    harmonic_constituents: [{ name: "K1", amplitude: 1 }],
  },
  { type: "subordinate", harmonic_constituents: [] },
];

test("counts each line once, under the engine's name, at its largest amplitude", () => {
  const { kept, dropped } = tcdConstituents(STATIONS);
  expect([...kept]).toEqual([
    ["M2", 1],
    ["Sa", 0.2],
    ["N2", 0.004],
    ["O1", 0.004],
  ]);
  expect(dropped.size).toBe(0);
});

test("past the limit, the lines smallest everywhere are left out, by name on a tie", () => {
  const { kept, dropped } = tcdConstituents(STATIONS, 3);
  expect([...kept.keys()]).toEqual(["M2", "Sa", "N2"]);
  expect([...dropped]).toEqual([["O1", 0.004]]);
});

test("reports what each station loses, largest first", () => {
  const stations = [
    { id: "a", ...STATIONS[0]! },
    { id: "b", ...STATIONS[1]! },
    { id: "c", ...STATIONS[2]! },
  ];
  expect(tcdConstituents(stations, 1).losses).toEqual([
    { id: "b", lines: 2, rss: Math.hypot(0.2, 0.004) },
    { id: "a", lines: 2, rss: Math.hypot(0.1, 0.004) },
  ]);
  expect(tcdConstituents(stations).losses).toEqual([]);
});
