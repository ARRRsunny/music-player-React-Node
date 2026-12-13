/**
 * Pure calibration solver: aggregates multi-pass acoustic arrival measurements
 * and computes causal delay compensation and optional loudness matching.
 */

export function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

export function roundTo(value, decimals) {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function solveCalibration(speakerMeasurements, options = {}) {
  const levelMatch = Boolean(options.levelMatch);
  const minSnrDb = Number.isFinite(options.minSnrDb) ? options.minSnrDb : 6;
  const warnings = [];

  const summaries = speakerMeasurements.map((speaker) => {
    const validPasses = (speaker.passes || []).filter(
      (p) => p && Number.isFinite(p.arrivalMs)
    );

    if (validPasses.length === 0) {
      warnings.push(
        `No usable acoustic signal detected from "${speaker.name || speaker.deviceId}".`
      );
      return {
        deviceId: speaker.deviceId,
        name: speaker.name || speaker.deviceId,
        detected: false,
        lowConfidence: true,
        arrivalMs: null,
        snrDb: 0,
        peakCorr: 0,
        rmsLevel: 0,
        autoDelayMs: 0,
        autoGain: 1,
        envelope: [],
      };
    }

    const highSnr = validPasses.filter((p) => (p.snrDb ?? 0) >= minSnrDb);
    const pool = highSnr.length > 0 ? highSnr : validPasses;
    const lowConfidence = highSnr.length === 0;
    if (lowConfidence) {
      warnings.push(
        `Low microphone SNR for "${speaker.name || speaker.deviceId}" (best ${Math.max(
          ...validPasses.map((p) => p.snrDb ?? 0)
        ).toFixed(1)} dB). Move closer or raise volume.`
      );
    }

    const bestPass = [...pool].sort((a, b) => (b.snrDb ?? 0) - (a.snrDb ?? 0))[0];

    let arrivalMs;
    if (pool.length === 1) {
      arrivalMs = pool[0].arrivalMs;
    } else if (pool.length === 2) {
      const diff = Math.abs(pool[0].arrivalMs - pool[1].arrivalMs);
      if (diff <= 4) {
        arrivalMs = (pool[0].arrivalMs + pool[1].arrivalMs) / 2;
      } else {
        arrivalMs = bestPass.arrivalMs;
        warnings.push(
          `Pass variance of ${diff.toFixed(1)} ms on "${
            speaker.name || speaker.deviceId
          }"; selected highest-SNR pass.`
        );
      }
    } else {
      arrivalMs = median(pool.map((p) => p.arrivalMs));
    }

    const avgSnr = pool.reduce((sum, p) => sum + (p.snrDb ?? 0), 0) / pool.length;
    const avgPeak = pool.reduce((sum, p) => sum + (p.peakCorr ?? 0), 0) / pool.length;
    const medRms = median(pool.map((p) => p.rmsLevel ?? 0));

    return {
      deviceId: speaker.deviceId,
      name: speaker.name || speaker.deviceId,
      detected: true,
      lowConfidence,
      arrivalMs: roundTo(arrivalMs, 3),
      snrDb: roundTo(avgSnr, 1),
      peakCorr: roundTo(avgPeak, 3),
      rmsLevel: medRms,
      autoDelayMs: 0,
      autoGain: 1,
      envelope: bestPass.envelope || [],
    };
  });

  const detectedSpeakers = summaries.filter((s) => s.detected);
  if (detectedSpeakers.length === 0) {
    return {
      ok: false,
      speakers: summaries,
      referenceDeviceId: null,
      spreadMs: 0,
      warnings,
    };
  }

  const maxArrivalMs = Math.max(...detectedSpeakers.map((s) => s.arrivalMs));
  const minArrivalMs = Math.min(...detectedSpeakers.map((s) => s.arrivalMs));
  const spreadMs = roundTo(maxArrivalMs - minArrivalMs, 2);

  if (spreadMs > 850) {
    warnings.push(
      `Large acoustic spread (${spreadMs} ms) detected across speakers; check Bluetooth latency or room noise.`
    );
  }

  const rmsValues = detectedSpeakers.map((s) => s.rmsLevel).filter((v) => v > 1e-6);
  const targetRms = rmsValues.length > 0 ? median(rmsValues) : 0;

  let referenceDeviceId = detectedSpeakers[0].deviceId;
  for (const s of detectedSpeakers) {
    s.autoDelayMs = roundTo(maxArrivalMs - s.arrivalMs, 2);
    if (s.autoDelayMs === 0) {
      referenceDeviceId = s.deviceId;
    }
    if (levelMatch && targetRms > 1e-6 && s.rmsLevel > 1e-6) {
      s.autoGain = roundTo(clamp(targetRms / s.rmsLevel, 0.25, 2.0), 2);
    } else {
      s.autoGain = 1;
    }
  }

  return {
    ok: true,
    speakers: summaries,
    referenceDeviceId,
    spreadMs,
    warnings,
  };
}
