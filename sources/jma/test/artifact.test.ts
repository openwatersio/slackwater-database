import { buildDatabase, credits, loadStations } from "@slackwater/database";
import { ByteBuffer } from "flatbuffers";
import { Root } from "../../../packages/database/src/generated/fbs/slackwater/root.ts";
import { expect, it } from "vitest";
import { PREDICTION_STATIONS } from "../import.ts";
import { validateArtifact } from "../validate.ts";

const db = await loadStations();
const stations = db.all.filter(({ id }) => id.startsWith("jma/"));
const pack = (records: typeof stations) =>
  buildDatabase(records, { credits, constituents: db.constituents });

it("detects a shifted chart datum in a supplied database", async () => {
  const original = db.byId(`jma/${PREDICTION_STATIONS[0]}`)!;
  const changed = {
    ...original,
    datums: { ...original.datums, CD: original.datums["CD"]! + 1 },
  };
  const bytes = pack(stations.map((s) => (s.id === original.id ? changed : s)));
  await expect(validateArtifact(bytes)).rejects.toThrow(
    `${PREDICTION_STATIONS[0]}-01-predictions.html: prediction comparison failed`,
  );
});

it("rejects a database that stores M1 90° away, on the lag JMA publishes", async () => {
  const records = stations.map((station) => ({
    ...station,
    harmonic_constituents: station.harmonic_constituents.map((c) =>
      c.name === "M1C" ? { ...c, phase: (c.phase + 270) % 360 } : c,
    ),
  }));
  await expect(validateArtifact(pack(records))).rejects.toThrow(
    /prediction comparison failed/,
  );
});

it("rejects a file missing an unsampled JMA station", async () => {
  await expect(
    validateArtifact(pack(stations.filter((s) => s.id !== "jma/AS"))),
  ).rejects.toThrow("station sets differ");
});

it("rejects a changed harmonic epoch at an unsampled JMA station", async () => {
  const records = stations.map((station) =>
    station.id === "jma/AS"
      ? { ...station, epoch: { start: "2000-01-01", end: "2001-01-01" } }
      : station,
  );
  await expect(validateArtifact(pack(records))).rejects.toThrow(
    "jma/AS: packaged prediction metadata differs from the source",
  );
});

it("rejects a packaged benchmark station withheld from the consumer catalogue", async () => {
  const id = `jma/${PREDICTION_STATIONS[0]}`;
  const records = stations.map((station) =>
    station.id === id
      ? { ...station, quality: { id, accepted: false, score: 0 } }
      : station,
  );
  await expect(validateArtifact(pack(records))).rejects.toThrow(
    `${id}: benchmark station is absent from the accepted catalogue`,
  );
});

it("rejects a file missing a harmonic at an unsampled JMA station", async () => {
  const records = stations.map((station) =>
    station.id === "jma/AS"
      ? {
          ...station,
          harmonic_constituents: station.harmonic_constituents.slice(1),
        }
      : station,
  );
  await expect(validateArtifact(pack(records))).rejects.toThrow(
    "jma/AS: packaged harmonics or chart datum differ from JMA snapshot",
  );
});

it("rejects a JMA station that clients would predict with subordinate offsets", async () => {
  const records = stations.map((s) =>
    s.id === "jma/WN"
      ? {
          ...s,
          type: "subordinate" as const,
          offsets: {
            reference: "jma/TK",
            height: { high: 1, low: 1, type: "fixed" as const },
            time: { high: 0, low: 0 },
          },
        }
      : s,
  );
  await expect(validateArtifact(pack(records))).rejects.toThrow(
    "jma/WN: expected a JMA reference tide station",
  );
});

function packedDefinitions() {
  const bytes = pack(stations);
  const buffer = new ByteBuffer(bytes);
  const root = Root.getRootAsRoot(buffer);
  const offset = buffer.__offset(root.bb_pos, 18);
  const vector = buffer.__vector(root.bb_pos + offset);
  const lines = Array.from(
    { length: root.constituentDefinitionsLength() },
    (_, i) => root.constituentDefinitions(i)!,
  );
  const line = (name: string) =>
    lines.find((d) => root.constituentNames(d.name()) === name)!;
  return { bytes, buffer, vector, line };
}

it("rejects an artifact with just M2 even when the engine knows the missing lines", async () => {
  const { bytes, buffer, vector, line } = packedDefinitions();
  buffer.writeInt32(vector, line("M2").bb_pos - vector);
  buffer.writeInt32(vector - 4, 1);
  await expect(validateArtifact(bytes)).rejects.toThrow(
    /no packaged definition/,
  );
});

it("requires definitions for compound members absent from the station constants", async () => {
  const { bytes, buffer, line } = packedDefinitions();
  const m6 = line("M6");
  const m8 = line("M8");
  // Point M6 to M8, then remove M8's definition while leaving its name in the file.
  buffer.writeUint16(m6.members(0)!.bb_pos, m8.name());
  buffer.writeUint16(m8.bb_pos + buffer.__offset(m8.bb_pos, 4), m6.name());
  await expect(validateArtifact(bytes)).rejects.toThrow(
    /no packaged definition for M8/,
  );
});

it("rejects a missing chart datum and a nonzero MSL in the packaged JMA frame", async () => {
  for (const datums of [{ MSL: 0 }, { MSL: 1, CD: -0.18 }] as Record<
    string,
    number
  >[]) {
    const records = stations.map((s) =>
      s.id === "jma/WN" ? { ...s, datums } : s,
    );
    await expect(validateArtifact(pack(records))).rejects.toThrow(
      "jma/WN: expected JMA tide-table datum",
    );
  }
});
