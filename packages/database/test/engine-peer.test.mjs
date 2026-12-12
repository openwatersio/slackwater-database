import { satisfies } from "semver";
import { expect, test } from "vitest";
import pkg from "../package.json" with { type: "json" };

test("the prediction engine remains an optional peer", () => {
  expect(pkg.dependencies).not.toHaveProperty("@slackwater/engine");
  expect(pkg.peerDependenciesMeta["@slackwater/engine"].optional).toBe(true);
});

test.each([
  ["1.0.0-beta.13", false],
  ["1.0.0-beta.14", true],
  ["1.0.1-beta.0", true],
  ["1.0.1", true],
  ["2.0.0-alpha.1", false],
  ["2.0.0-beta.0", true],
  ["2.0.0-beta.1", true],
  ["2.0.0", true],
  ["2.1.0-beta.0", false],
  ["3.0.0", true],
])("engine %s has the expected peer compatibility", (version, supported) => {
  const range = pkg.peerDependencies["@slackwater/engine"];
  expect(satisfies(version, range)).toBe(supported);
});
