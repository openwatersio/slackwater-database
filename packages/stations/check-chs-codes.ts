import {
  distanceKm,
  identity,
  SAME_NAME_KM,
  SAME_WATER_KM,
  type IwlsStation,
} from "../../sources/chs/chs.ts";
import tideStations from "../../sources/chs/stations.json" with { type: "json" };
import { readStationFiles } from "./station-files.ts";

const DIRECTORY = "https://tides.gc.ca/en/stations";
const IWLS = "https://api-iwls.dfo-mpo.gc.ca/api/v1/stations";

async function get(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
}

const [page, iwls] = await Promise.all([
  get(DIRECTORY).then((response) => response.text()),
  get(IWLS).then((response) => response.json() as Promise<IwlsStation[]>),
]);

// The public directory includes every row in its table configuration.
const table = page.match(
  /<table\b[^>]*\bid="station-list"[^>]*\bdata-wb-tables="([^"]+)"/,
)?.[1];
if (!table)
  throw new Error("CHS public station directory is missing its station table");
const { data } = JSON.parse(
  table.replaceAll("&quot;", '"').replaceAll("&amp;", "&"),
) as {
  data: [link: string, series: string, code: string][];
};
const listed = new Map(
  data
    .filter(
      ([link, , code]) =>
        /^\d{5}$/.test(code) &&
        new RegExp(`href="/en/stations/${code}(?:/currents)?"`).test(link),
    )
    .map(([, series, code]) => [code, series]),
);
const normalize = (name: string) =>
  name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

const ports = [
  ...tideStations.map((station) => ({ ...station, kind: "tide" as const })),
  ...readStationFiles().flatMap((file) => {
    if (file.provider !== "chs" || file.derived) return [];
    const [id] = file.sources;
    if (!id || !file.name || !file.position)
      throw new Error(`${file.file}: incomplete CHS station identity`);
    const [latitude, longitude] = file.position;
    return [
      {
        id,
        name: file.name,
        aliases: file.aliases ?? [],
        latitude,
        longitude,
        kind: file.kind,
      },
    ];
  }),
];

const used = new Set<string>();
const codes = ports.map((port) => {
  const series = port.kind === "tide" ? "wlp" : "wcsp1";
  const names = new Set([port.name, ...port.aliases].map(normalize));
  const candidates = iwls.flatMap((station) => {
    if (port.id.startsWith("chs/") && port.id !== `chs/${station.code}`)
      return [];
    if (!listed.get(station.code)?.includes(`>${series}<`)) return [];
    if (!station.timeSeries?.some(({ code }) => code === series)) return [];
    const km = distanceKm(port, station);
    if (km > SAME_NAME_KM || !Number.isFinite(km)) return [];
    const { name, aliases } = identity(station);
    const named = [name, ...aliases].some((value) =>
      names.has(normalize(value)),
    );
    return [{ station, km, named }];
  });
  const close = candidates.filter(({ km }) => km <= SAME_WATER_KM);
  const matches =
    close.length === 1
      ? close
      : (close.length ? close : candidates).filter(({ named }) => named);
  if (matches.length !== 1)
    throw new Error(
      `${port.id}: ${matches.length} matches in the current CHS directory`,
    );
  const { code } = matches[0]!.station;
  const key = `${port.kind}/${code}`;
  if (used.has(key))
    throw new Error(`${port.id}: CHS code ${key} already matched a station`);
  used.add(key);
  return [port.id, code] as const;
});

console.log(
  JSON.stringify(
    {
      source: DIRECTORY,
      stations: Object.fromEntries(
        codes.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      ),
    },
    null,
    2,
  ),
);
