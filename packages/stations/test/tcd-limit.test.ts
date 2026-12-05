import { expect, test } from "vitest";
import { tcdConstituentNames } from "../tcd-limit.ts";

test("counts each line once, under the engine's name, where it has an amplitude", () => {
  const names = tcdConstituentNames([
    {
      type: "reference",
      harmonic_constituents: [
        { name: "M2", amplitude: 1 },
        { name: "SA", amplitude: 0.1 },
        { name: "S2", amplitude: 0 },
      ],
    },
    {
      type: "reference",
      harmonic_constituents: [{ name: "Sa", amplitude: 0.2 }],
    },
    {
      type: "reference",
      quality: { accepted: false },
      harmonic_constituents: [{ name: "K1", amplitude: 1 }],
    },
    { type: "subordinate", harmonic_constituents: [] },
  ]);
  expect([...names].sort()).toEqual(["M2", "Sa"]);
});
