import { expect, it } from "vitest";
import { validateArtifact } from "../validate.ts";

it("compares the bundled database with every pinned JMA prediction week", async () => {
  const results = await validateArtifact();
  expect(results).toHaveLength(24);
  expect(results.reduce((sum, week) => sum + week.points, 0)).toBe(4032);
});
