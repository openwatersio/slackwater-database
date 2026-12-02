/**
 * XTide Docker interface for running tide predictions from TCD files.
 */

import { execFileSync } from "child_process";
import { readFileSync, rmSync } from "fs";
import { join } from "path";

export interface TideEvent {
  time: Date;
  // For currents, high is max flood and low is max ebb
  type: "high" | "low";
  height: number; // meters, or knots for currents
  units?: string; // as printed by XTide, e.g. "m" or "kt"
}

/**
 * Format a date for XTide command line (YYYY-MM-DD HH:MM)
 */
function formatXTideDate(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  const hour = String(date.getUTCHours()).padStart(2, "0");
  const minute = String(date.getUTCMinutes()).padStart(2, "0");
  return `${year}-${month}-${day} ${hour}:${minute}`;
}

function csvFields(line: string): string[] {
  const fields: string[] = [];
  const row = line + ",";
  // Consume a trailing comma with every field so empty values keep their column.
  const field = /(?:"((?:""|[^"])*)"|([^",]*)),/y;
  while (field.lastIndex < row.length) {
    const match = field.exec(row);
    if (!match) throw new Error(`Invalid XTide CSV record: ${line}`);
    fields.push((match[1]?.replaceAll('""', '"') ?? match[2]!).trim());
  }
  return fields;
}

export function parseXTideCSV(output: string): TideEvent[] {
  const events: TideEvent[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (
      !line.trim() ||
      line.startsWith("#") ||
      line === "Location,Date,Time,Value,Event"
    )
      continue;

    const fields = csvFields(line);
    const [, date = "", clock = "", value = "", event] = fields;
    if (fields.length !== 5 || !event)
      throw new Error(`Invalid XTide CSV record: ${line}`);
    if (!["High Tide", "Low Tide", "Max Flood", "Max Ebb"].includes(event))
      continue;

    const match = /^(0?[1-9]|1[0-2]):([0-5]\d) (AM|PM) UTC$/.exec(clock);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !match)
      throw new Error(`Invalid XTide timestamp: ${line}`);
    const hour = (Number(match[1]) % 12) + (match[3] === "PM" ? 12 : 0);
    const time = new Date(
      `${date}T${String(hour).padStart(2, "0")}:${match[2]}:00Z`,
    );
    if (!Number.isFinite(+time) || time.toISOString().slice(0, 10) !== date)
      throw new Error(`Invalid XTide timestamp: ${line}`);

    const level = /^([+-]?\d+(?:\.\d+)?)\s+(m|ft|kt)$/.exec(value);
    const height = Number(level?.[1]);
    if (!level || !Number.isFinite(height))
      throw new Error(`Invalid XTide value: ${line}`);
    events.push({
      time,
      type: event === "High Tide" || event === "Max Flood" ? "high" : "low",
      height,
      units: level[2]!,
    });
  }
  return events;
}

/**
 * Get tide predictions from XTide using the built TCD file.
 *
 * @param stationName - Full station name as it appears in the TCD (e.g., "Boston, MA, United States")
 * @param startDate - Start date for predictions
 * @param endDate - End date for predictions
 * @param units - Display units XTide converts the file into, meters or feet
 * @returns Array of tide events (high/low)
 */
export function getXTidePredictions(
  stationName: string,
  startDate: Date,
  endDate: Date,
  units: "m" | "ft" = "m",
): TideEvent[] {
  const startStr = formatXTideDate(startDate);
  const endStr = formatXTideDate(endDate);

  // Run XTide via Docker using execFileSync for safety
  const args = [
    ...xtideCommand(),
    // Bounds and CSV timestamps must use UTC; JS cannot parse every local zone abbreviation.
    "-z",
    "y",
    // -l: location
    "-l",
    stationName,
    // -b: begin time
    "-b",
    startStr,
    // -e: end time
    "-e",
    endStr,
    // -f c: CSV format
    "-f",
    "c",
    // -m p: mode=plain (no colors/formatting)
    "-m",
    "p",
    // -u: display units
    "-u",
    units,
  ];

  try {
    console.log("Running XTide command:", ["docker", ...args]);
    const output = execFileSync("docker", args, {
      encoding: "utf-8",
      cwd: process.cwd(),
      maxBuffer: 10 * 1024 * 1024, // 10MB buffer for large outputs
    });

    return parseXTideCSV(output).filter(
      ({ time }) => time >= startDate && time < endDate,
    );
  } catch (error: any) {
    throw new Error(
      `XTide command failed for station "${stationName}": ${error.message}`,
    );
  }
}

/**
 * Get XTide's "about" listing for a station as a map of field to value, e.g.
 * "Coordinates", "Reference", "Native units", "Flood direction".
 */
export function getXTideAbout(stationName: string): Map<string, string> {
  const output = execFileSync(
    "docker",
    [...xtideCommand(), "-l", stationName, "-m", "a"],
    { encoding: "utf-8", cwd: process.cwd() },
  );

  const fields = new Map<string, string>();
  for (const line of output.split("\n")) {
    const match = line.match(/^(\S+(?: \S+)*)\s{2,}(.*)$/);
    if (match && !fields.has(match[1]!)) {
      fields.set(match[1]!, match[2]!.trim());
    }
  }
  return fields;
}

function xtideCommand(): string[] {
  // XTide converts TCD strings from Latin-1 to the locale, so pin the C locale, which passes UTF-8 bytes through
  return ["compose", "run", "--rm", "-e", "LC_ALL=C", "xtide"];
}

/**
 * Check if XTide Docker image is available.
 */
export function checkXTideAvailable(): boolean {
  try {
    execFileSync("docker", ["compose", "config", "xtide"], {
      stdio: "ignore",
      cwd: process.cwd(),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Dump the built TCD with restore_tide_db, so tests see what build_tide_db
 * stored rather than what it was given. The dump is deleted after reading so
 * it stays out of the dist artifact.
 */
export function restoreTcd(): { harmonics: string; offsets: string } {
  execFileSync(
    "docker",
    [
      "compose",
      "run",
      "--rm",
      "--entrypoint",
      "restore_tide_db",
      "build-tcd",
      "/dist/harmonics.tcd",
      "/dist/restored",
    ],
    { cwd: process.cwd() },
  );
  const read = (ext: string) => {
    const path = join(process.cwd(), "dist", `restored.${ext}`);
    const text = readFileSync(path, "utf-8");
    rmSync(path);
    return text;
  };
  return { harmonics: read("txt"), offsets: read("xml") };
}
