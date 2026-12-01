/**
 * Generate tide predictions directly from station harmonics using @slackwater/engine.
 * This serves as the baseline for validating XTide TCD predictions.
 */

import { createTidePredictor } from "@slackwater/engine";
import type { Station } from "@slackwater/database";
import type { TideEvent } from "./xtide.js";

function referenceWindow(
  start: Date,
  end: Date,
  firstOffset: number,
  secondOffset: number,
) {
  return {
    start: new Date(+start - Math.max(firstOffset, secondOffset) * 60_000),
    end: new Date(+end - Math.min(firstOffset, secondOffset) * 60_000),
  };
}

/**
 * Generate tide predictions from a reference station's harmonic constituents.
 *
 * @param station - Station with harmonic constituents
 * @param startDate - Start date for predictions
 * @param endDate - End date for predictions
 * @returns Array of tide events (high/low)
 */
export function getEnginePredictions(
  station: Station,
  startDate: Date,
  endDate: Date,
): TideEvent[] {
  if (station.type !== "reference") {
    throw new Error(
      `Station ${station.id} is not a reference station. Cannot generate direct predictions from subordinate stations.`,
    );
  }

  if (
    !station.harmonic_constituents ||
    station.harmonic_constituents.length === 0
  ) {
    throw new Error(
      `Station ${station.id} has no harmonic constituents defined.`,
    );
  }

  // Create constituents array for tide-predictor
  const constituents = station.harmonic_constituents.map((hc) => ({
    name: hc.name,
    amplitude: hc.amplitude,
    phase: hc.phase,
  }));

  const datums = station.datums;
  const chartDatum = station.chart_datum;
  if (!chartDatum)
    throw new Error(
      `${station.id}: cannot compare heights without a chart datum`,
    );
  const msl = datums["MSL"];
  const chartLevel = datums[chartDatum];
  if (!Number.isFinite(msl) || !Number.isFinite(chartLevel))
    throw new Error(
      `${station.id}: cannot compare heights without finite MSL and ${chartDatum} levels`,
    );
  const predictor = createTidePredictor(constituents, {
    offset: msl! - chartLevel!,
    // XTide lists shallow turns that the engine's display threshold suppresses.
    prominenceThreshold: 0,
  });

  // Get extreme predictions (high/low tides)
  const extremes = predictor.getExtremesPrediction({
    start: startDate,
    end: endDate,
  });

  // Convert to TideEvent format
  const events: TideEvent[] = extremes.map((extreme) => ({
    time: extreme.time,
    type: extreme.high ? "high" : "low",
    height: extreme.level, // level is the height in meters
  }));

  return events;
}

/**
 * Generate tide predictions for a subordinate station by applying offsets
 * to the reference station's predictions.
 *
 * @param station - Subordinate station with offsets
 * @param referenceStation - Reference station
 * @param startDate - Start date for predictions
 * @param endDate - End date for predictions
 * @returns Array of tide events (high/low)
 */
export function getSubordinatePredictions(
  station: Station,
  referenceStation: Station,
  startDate: Date,
  endDate: Date,
): TideEvent[] {
  if (station.type !== "subordinate" || !station.offsets) {
    throw new Error(
      `Station ${station.id} is not a subordinate station with offsets.`,
    );
  }

  const offsets = station.offsets;
  const timeHigh = offsets.time?.high ?? 0;
  const timeLow = offsets.time?.low ?? 0;
  const window = referenceWindow(startDate, endDate, timeHigh, timeLow);
  const refPredictions = getEnginePredictions(
    referenceStation,
    window.start,
    window.end,
  );
  const heightType = offsets.height?.type ?? "ratio";
  const heightHigh = offsets.height?.high ?? (heightType === "ratio" ? 1 : 0);
  const heightLow = offsets.height?.low ?? (heightType === "ratio" ? 1 : 0);

  // Apply offsets to each prediction
  const subordinatePredictions: TideEvent[] = refPredictions.map((event) => {
    const isHigh = event.type === "high";
    const timeOffset = isHigh ? timeHigh : timeLow;
    const heightOffset = isHigh ? heightHigh : heightLow;

    // Apply time offset (in minutes)
    const newTime = new Date(event.time.getTime() + timeOffset * 60 * 1000);

    // Apply height offset
    let newHeight: number;
    if (heightType === "ratio") {
      newHeight = event.height * heightOffset;
    } else {
      // heightType === "fixed"
      newHeight = event.height + heightOffset;
    }

    return {
      time: newTime,
      type: event.type,
      height: newHeight,
    };
  });

  return subordinatePredictions.filter(
    ({ time }) => time >= startDate && time < endDate,
  );
}

/**
 * Get predictions for any station (reference or subordinate).
 *
 * @param station - Station to predict
 * @param stations - All stations (needed to find reference for subordinate stations)
 * @param startDate - Start date for predictions
 * @param endDate - End date for predictions
 * @returns Array of tide events
 */
export function getPredictions(
  station: Station,
  stations: Station[],
  startDate: Date,
  endDate: Date,
): TideEvent[] {
  if (station.type === "reference") {
    return getEnginePredictions(station, startDate, endDate);
  } else if (station.type === "subordinate" && station.offsets) {
    const refId = station.offsets.reference;
    const refStation = stations.find((s) => s.id === refId);
    if (!refStation) {
      throw new Error(
        `Reference station ${refId} not found for subordinate station ${station.id}`,
      );
    }
    return getSubordinatePredictions(station, refStation, startDate, endDate);
  } else {
    throw new Error(
      `Cannot generate predictions for station ${station.id} of type ${station.type}`,
    );
  }
}

/**
 * Get max flood (high) and max ebb (low) predictions in knots for a current
 * station. A reference current is its harmonic sum plus the mean flow; a
 * subordinate shifts each extreme by its flood or ebb time offset and scales
 * it by its speed ratio.
 */
export function getCurrentPredictions(
  station: Station,
  stations: Station[],
  startDate: Date,
  endDate: Date,
): TideEvent[] {
  const offsets = station.current?.offsets;
  const reference = offsets
    ? stations.find((s) => s.id === offsets.reference)
    : station;
  if (!reference?.harmonic_constituents.length) {
    throw new Error(`No reference current with harmonics for ${station.id}`);
  }

  const predictor = createTidePredictor(reference.harmonic_constituents, {
    offset: reference.current?.mean_flow ?? 0,
    prominenceThreshold: 0,
  });
  const window = referenceWindow(
    startDate,
    endDate,
    offsets?.flood_time ?? 0,
    offsets?.ebb_time ?? 0,
  );
  const extremes = predictor.getExtremesPrediction(window);
  const events: TideEvent[] = [];
  for (const extreme of extremes) {
    const flood = extreme.high;
    if (flood ? extreme.level <= 0 : extreme.level >= 0) continue;
    const minutes = (flood ? offsets?.flood_time : offsets?.ebb_time) ?? 0;
    const ratio =
      (flood ? offsets?.flood_speed_ratio : offsets?.ebb_speed_ratio) ?? 1;
    const time = new Date(extreme.time.getTime() + minutes * 60_000);
    if (time < startDate || time >= endDate) continue;
    events.push({
      time,
      type: flood ? "high" : "low",
      height: extreme.level * ratio,
    });
  }
  return events;
}
