// One thread of rotaryRatios: the year ratios of each model it is handed.
import { parentPort, workerData } from "node:worker_threads";
import { yearRatios, type RotaryJob } from "./rotary.ts";

parentPort!.postMessage(
  (workerData as RotaryJob[]).map(({ label, model }) =>
    yearRatios(model, label),
  ),
);
