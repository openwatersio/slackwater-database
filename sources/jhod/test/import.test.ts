import {
  cp,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  FIXTURES_DIR,
  importSnapshot,
  refreshSnapshot,
  verifySnapshot,
} from "../import.ts";
import { validate } from "../validate.ts";

describe("JHOD pinned import", () => {
  it("refuses a refresh when its snapshot output is locked", async () => {
    const root = await mkdtemp(join(tmpdir(), "jhod-test-"));
    const fixtures = join(root, "fixtures");
    try {
      await mkdir(`${fixtures}.lock`);
      await expect(
        refreshSnapshot(`${fixtures}/`, async () => {
          throw new Error("unexpected request while locked");
        }),
      ).rejects.toThrow(/locked/i);
      expect(await readdir(`${fixtures}.lock`)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it("preserves an unreviewed record added after the withdrawal check", async () => {
    const root = await mkdtemp(join(tmpdir(), "jhod-test-"));
    const out = join(root, "jhod");
    const original = fs.writeFile;
    let inserted = false;
    const spy = vi
      .spyOn(fs, "writeFile")
      .mockImplementation(async (...args) => {
        await original(...args);
        if (!inserted && String(args[0]).startsWith(out + "/")) {
          inserted = true;
          await original(join(out, "0001.json"), "concurrent record\n");
        }
      });
    syncBuiltinESMExports();
    try {
      await importSnapshot(FIXTURES_DIR, root);
      expect(await readFile(join(out, "0001.json"), "utf8")).toBe(
        "concurrent record\n",
      );
    } finally {
      spy.mockRestore();
      syncBuiltinESMExports();
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);
  it("serializes imports of the same output and releases the lock afterward", async () => {
    const root = await mkdtemp(join(tmpdir(), "jhod-test-"));
    try {
      const results = await Promise.allSettled([
        importSnapshot(FIXTURES_DIR, root),
        importSnapshot(FIXTURES_DIR, root),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const rejected = results.find((r) => r.status === "rejected");
      expect(
        rejected?.status === "rejected" && String(rejected.reason),
      ).toMatch(/locked/i);
      expect(await importSnapshot(FIXTURES_DIR, root)).toBe(20);
      expect(await readdir(join(root, "jhod"))).toHaveLength(20);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);
  it("finds only the 20 gauges linking complete JHOD constants", async () => {
    expect((await verifySnapshot()).harmonics).toHaveLength(20);
  });

  it("rejects a changed response before touching existing records", async () => {
    const root = await mkdtemp(join(tmpdir(), "jhod-test-"));
    try {
      await cp(FIXTURES_DIR, join(root, "fixtures"), { recursive: true });
      await writeFile(join(root, "fixtures", "0154-constants.html"), "corrupt");
      await mkdir(join(root, "data", "jhod"), { recursive: true });
      await writeFile(join(root, "data", "jhod", "0154.json"), "previous\n");
      await expect(
        importSnapshot(join(root, "fixtures"), join(root, "data")),
      ).rejects.toThrow(/checksum/i);
      expect(
        await readFile(join(root, "data", "jhod", "0154.json"), "utf8"),
      ).toBe("previous\n");
      expect(await readdir(join(root, "data", "jhod"))).toEqual(["0154.json"]);
      expect(await readdir(join(root, "data"))).toEqual(["jhod"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps a missing page from silently removing a published station", async () => {
    const root = await mkdtemp(join(tmpdir(), "jhod-test-"));
    try {
      await cp(FIXTURES_DIR, root, { recursive: true });
      const manifestPath = join(root, "manifest.json");
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      manifest.files = manifest.files.filter(
        (entry: { path: string }) => entry.path !== "0154-constants.html",
      );
      await writeFile(manifestPath, JSON.stringify(manifest));
      await expect(verifySnapshot(root)).rejects.toThrow(/missing.*0154/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("matches the publisher's hourly predictions at all 20 stations", async () => {
    const results = await validate();
    expect(results).toHaveLength(20);
    expect(Math.max(...results.map((r) => r.maximum))).toBeLessThan(0.025);
    expect(Math.max(...results.map((r) => r.rmse))).toBeLessThan(0.012);
  });

  it("rejects M1 stored 90° away, on the lag JHOD publishes", async () => {
    const root = await mkdtemp(join(tmpdir(), "jhod-test-"));
    try {
      const out = join(root, "jhod");
      await cp(new URL("../../../data/jhod", import.meta.url), out, {
        recursive: true,
      });
      for (const name of await readdir(out)) {
        const station = JSON.parse(await readFile(join(out, name), "utf8"));
        const m1 = station.harmonic_constituents.find(
          (c: { name: string }) => c.name === "M1C",
        );
        m1.phase = (m1.phase + 270) % 360;
        await writeFile(join(out, name), JSON.stringify(station));
      }
      await expect(validate(FIXTURES_DIR, root)).rejects.toThrow(
        /prediction comparison failed/,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Holds whether 0057's pinned page is the withdrawn table under JHOD's notice,
  // or the corrected one without it.
  it("gives Miyakejima the constants JHOD corrected", async () => {
    const { harmonics, contents } = await verifySnapshot();
    const miyakejima = harmonics.find((h) => h.id === "0057")!;
    expect(
      miyakejima.constituents.find((c) => c.name === "M2")!.amplitude,
    ).toBe(0.3415);
    // The period stated beside the withdrawn table is another gauge's.
    expect("epoch" in miyakejima).toBe(!contents.has("0057-correction.html"));
  });

  describe("refreshing a gauge whose constants a notice corrects", () => {
    const M2 = "81.21";
    const withM2 = (page: string, amplitude: string) =>
      page.replace(M2, amplitude);

    /** Shift_JIS bytes, which the notice is published in. */
    function shiftJis(html: string) {
      const decoder = new TextDecoder("shift_jis");
      const codes = new Map<string, number[]>();
      for (let high = 0x81; high <= 0x9f; high++)
        for (let low = 0x40; low <= 0xfc; low++)
          codes.set(decoder.decode(new Uint8Array([high, low])), [high, low]);
      return Buffer.from(
        [...html].flatMap((c) => codes.get(c) ?? [c.charCodeAt(0)]),
      );
    }

    /** A notice, laid out as JHOD's, that corrects `wrong` to `correct`. */
    function noticeFor(wrong: string, correct: string) {
      const cells = (page: string) =>
        page
          .split(/<tr\b[^>]*>/i)
          .map((row) =>
            [...row.matchAll(/<td\b[^>]*>(.*?)<\/td>/gis)].map((cell) =>
              cell[1]!.replace(/<[^>]*>/g, "").trim(),
            ),
          )
          .filter((row) => row.length === 6);
      const right = cells(correct);
      const rows = cells(wrong).map((row, i) =>
        [row[0], row[1], row[3], row[4], row[5], right[i]![4], right[i]![5]]
          .map((cell) => `<td>${cell}</td>`)
          .join(""),
      );
      return shiftJis(
        `<table><tr><td>誤</td><td>正</td></tr><tr>${rows.join("</tr><tr>")}</tr></table>`,
      );
    }

    /** Refreshes a snapshot that pins Sasebo's wrong page and a notice. */
    async function refresh(serve: (page: string) => string) {
      const root = await mkdtemp(join(tmpdir(), "jhod-test-"));
      try {
        await cp(FIXTURES_DIR, root, { recursive: true });
        const path = join(root, "manifest.json");
        const manifest = JSON.parse(await readFile(path, "utf8"));
        const page = await readFile(join(root, "0154-constants.html"), "utf8");
        const wrong = withM2(page, "91.21");
        const pin = async (name: string, body: string | Buffer) => {
          await writeFile(join(root, name), body);
          return createHash("sha256").update(body).digest("hex");
        };
        const entry = manifest.files.find(
          (f: { path: string }) => f.path === "0154-constants.html",
        );
        entry.sha256 = await pin(entry.path, wrong);
        const notice = {
          path: "0154-correction.html",
          url: "https://example.invalid/notice",
          sha256: await pin("0154-correction.html", noticeFor(wrong, page)),
        };
        manifest.files.push(notice);
        const before = JSON.stringify(manifest);
        await writeFile(path, before);
        const byUrl = new Map<string, string>(
          manifest.files.map((f: { url: string; path: string }) => [
            f.url,
            f.path,
          ]),
        );
        const request: typeof fetch = async (input) => {
          const name = byUrl.get(String(input));
          if (!name || name.endsWith("-correction.html"))
            throw new Error(`Unexpected URL: ${String(input)}`);
          return new Response(
            name === entry.path
              ? serve(page)
              : await readFile(join(FIXTURES_DIR, name), "utf8"),
          );
        };
        await refreshSnapshot(root, request).catch(async (error: unknown) => {
          expect(await readFile(path, "utf8")).toBe(before);
          throw error;
        });
        const next = await verifySnapshot(root);
        const sasebo = next.harmonics.find((h) => h.id === "0154")!;
        return {
          m2: sasebo.constituents.find((c) => c.name === "M2")!.amplitude,
          epoch: sasebo.epoch,
          notice: next.manifest.files.find((f) => f.path === notice.path),
          pinned: (await readdir(root)).includes(notice.path),
          expected: { ...notice, retrievedAt: manifest.retrievedAt },
        };
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }

    it("keeps the notice while the page still gives the wrong table", async () => {
      const result = await refresh((page) => withM2(page, "91.21"));
      expect(result).toMatchObject({ m2: 0.8121, pinned: true });
      expect(result.epoch).toBeUndefined();
      expect(result.notice).toEqual(result.expected);
    });

    it("drops the notice once the page gives the correct table", async () => {
      const result = await refresh((page) => page);
      expect(result).toMatchObject({
        m2: 0.8121,
        pinned: false,
        epoch: { start: "2011-01-01", end: "2020-12-31" },
      });
      expect(result.notice).toBeUndefined();
    });

    it("refuses a page that gives neither table", async () => {
      await expect(refresh((page) => withM2(page, "71.21"))).rejects.toThrow(
        /0154.*notice doesn't correct this table/,
      );
    });
  });

  it("rejects a successful HTTP response containing an error page", async () => {
    const root = await mkdtemp(join(tmpdir(), "jhod-test-"));
    try {
      await cp(FIXTURES_DIR, root, { recursive: true });
      const body = "<html><title>Temporarily unavailable</title></html>";
      await writeFile(join(root, "0154-gauge.html"), body);
      const manifestPath = join(root, "manifest.json");
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      manifest.files.find(
        (entry: { path: string }) => entry.path === "0154-gauge.html",
      ).sha256 = createHash("sha256").update(body).digest("hex");
      await writeFile(manifestPath, JSON.stringify(manifest));
      await expect(verifySnapshot(root)).rejects.toThrow(/0154.*gauge/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refuses to prune a gauge whose refreshed page lost its constants link", async () => {
    const root = await mkdtemp(join(tmpdir(), "jhod-test-"));
    try {
      const fixtures = join(root, "fixtures");
      await cp(FIXTURES_DIR, fixtures, { recursive: true });
      await mkdir(join(root, "data", "jhod"), { recursive: true });
      await writeFile(join(root, "data", "jhod", "0154.json"), "previous\n");
      const page = (
        await readFile(join(fixtures, "0154-gauge.html"), "utf8")
      ).replace("hc_e.php?s=0154", "unavailable.php?s=0154");
      await writeFile(join(fixtures, "0154-gauge.html"), page);
      const path = join(fixtures, "manifest.json");
      const manifest = JSON.parse(await readFile(path, "utf8"));
      manifest.files.find(
        (entry: { path: string }) => entry.path === "0154-gauge.html",
      ).sha256 = createHash("sha256").update(page).digest("hex");
      await writeFile(path, JSON.stringify(manifest));
      await expect(
        importSnapshot(fixtures, join(root, "data")),
      ).rejects.toThrow(/withdrawal.*0154/i);
      await expect(
        importSnapshot(fixtures, join(root, "data"), ["0158"]),
      ).rejects.toThrow(/withdrawal.*0154/i);
      expect(
        await readFile(join(root, "data", "jhod", "0154.json"), "utf8"),
      ).toBe("previous\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("preserves the current snapshot when a refresh loses a published gauge", async () => {
    const root = await mkdtemp(join(tmpdir(), "jhod-test-"));
    try {
      await cp(FIXTURES_DIR, root, { recursive: true });
      const current = await readFile(join(root, "manifest.json"), "utf8");
      const manifest = JSON.parse(current);
      const byUrl = new Map<string, string>(
        manifest.files.map((entry: { url: string; path: string }) => [
          entry.url,
          entry.path,
        ]),
      );
      const request: typeof fetch = async (input) => {
        const url = input instanceof Request ? input.url : input.toString();
        const path = byUrl.get(url);
        if (!path) throw new Error(`Unexpected URL: ${url}`);
        let page = await readFile(join(FIXTURES_DIR, path), "utf8");
        if (path === "0154-gauge.html")
          page = page.replace("hc_e.php?s=0154", "unavailable.php?s=0154");
        return new Response(page);
      };
      await expect(refreshSnapshot(root, request)).rejects.toThrow(
        /withdrawal.*0154/i,
      );
      expect(await readFile(join(root, "manifest.json"), "utf8")).toBe(current);
      await refreshSnapshot(root, request, ["0154"]);
      expect((await verifySnapshot(root)).harmonics).toHaveLength(19);
      expect(await readdir(root)).not.toContain("0154-constants.html");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refuses a prediction comparison with a mismatched imported station set", async () => {
    const root = await mkdtemp(join(tmpdir(), "jhod-test-"));
    try {
      await mkdir(join(root, "jhod"));
      await writeFile(join(root, "jhod", "9999.json"), "{}");
      await expect(validate(FIXTURES_DIR, root)).rejects.toThrow(
        /station set/i,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("compares the imported datum rather than recomputing it from the snapshot", async () => {
    const root = await mkdtemp(join(tmpdir(), "jhod-test-"));
    try {
      await cp(
        new URL("../../../data/jhod", import.meta.url),
        join(root, "jhod"),
        { recursive: true },
      );
      const path = join(root, "jhod", "0154.json");
      const station = JSON.parse(await readFile(path, "utf8"));
      station.datums.MSL += 1;
      await writeFile(path, JSON.stringify(station));
      await expect(validate(FIXTURES_DIR, root)).rejects.toThrow(
        /0154.*prediction comparison failed/i,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("preserves the pinned snapshot when the publisher is unavailable", async () => {
    const root = await mkdtemp(join(tmpdir(), "jhod-test-"));
    try {
      await writeFile(join(root, "manifest.json"), "previous\n");
      await expect(
        refreshSnapshot(
          root,
          async () => new Response("unavailable", { status: 503 }),
        ),
      ).rejects.toThrow(/503/);
      expect(await readFile(join(root, "manifest.json"), "utf8")).toBe(
        "previous\n",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("writes the full release at published precision and removes withdrawn records", async () => {
    const root = await mkdtemp(join(tmpdir(), "jhod-test-"));
    try {
      await mkdir(join(root, "jhod"));
      await writeFile(join(root, "jhod", "9999.json"), "withdrawn\n");
      expect(await importSnapshot(FIXTURES_DIR, root, ["9999"])).toBe(20);
      expect(await readdir(join(root, "jhod"))).toHaveLength(20);
      const sasebo = JSON.parse(
        await readFile(join(root, "jhod", "0154.json"), "utf8"),
      );
      expect(sasebo).toMatchObject({
        chart_datum: "NLLW",
        datums: { NLLW: 0, MSL: 1.65 },
      });
      expect(
        sasebo.harmonic_constituents.find(
          (c: { name: string }) => c.name === "M2",
        ),
      ).toEqual({ name: "M2", amplitude: 0.8121, phase: 340.82222222222 });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);
});
