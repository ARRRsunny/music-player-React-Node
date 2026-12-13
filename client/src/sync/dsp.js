export function nextPow2(n) {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

export function fft(re, im, inverse = false) {
  const n = re.length;
  if (n <= 1) return;

  let j = 0;
  for (let i = 1; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (sign * 2 * Math.PI) / len;
    const wStepRe = Math.cos(angle);
    const wStepIm = Math.sin(angle);

    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < half; k++) {
        const evenIdx = i + k;
        const oddIdx = evenIdx + half;
        const oddRe = re[oddIdx] * wRe - im[oddIdx] * wIm;
        const oddIm = re[oddIdx] * wIm + im[oddIdx] * wRe;

        re[oddIdx] = re[evenIdx] - oddRe;
        im[oddIdx] = im[evenIdx] - oddIm;
        re[evenIdx] += oddRe;
        im[evenIdx] += oddIm;

        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
      }
    }
  }

  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

export function generateCalibrationChirp(
  sampleRate,
  durationSec = 0.3,
  fStart = 250,
  fEnd = 5500,
  amplitude = 0.8
) {
  const length = Math.max(64, Math.round(sampleRate * durationSec));
  const out = new Float32Array(length);
  const k = Math.log(fEnd / fStart);
  const fadeSamples = Math.min(Math.floor(length / 4), Math.round(sampleRate * 0.015));

  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const phase =
      2 * Math.PI * fStart * (durationSec / k) * (Math.exp((t / durationSec) * k) - 1);
    let env = 1;
    if (i < fadeSamples) {
      env = 0.5 * (1 - Math.cos((Math.PI * i) / fadeSamples));
    } else if (i >= length - fadeSamples) {
      const rem = length - 1 - i;
      env = 0.5 * (1 - Math.cos((Math.PI * rem) / fadeSamples));
    }
    out[i] = amplitude * env * Math.sin(phase);
  }
  return out;
}

export function detectChirpInWindow(windowSamples, sampleRate, template) {
  const L_y = windowSamples.length;
  const L_t = template.length;
  if (L_y <= L_t + 16) {
    return {
      detected: false,
      offsetSamples: null,
      offsetMs: null,
      peakCorr: 0,
      snrDb: 0,
      rmsLevel: 0,
      envelope: [],
    };
  }

  let meanY = 0;
  for (let i = 0; i < L_y; i++) meanY += windowSamples[i];
  meanY /= L_y;

  const y = new Float64Array(L_y);
  for (let i = 0; i < L_y; i++) y[i] = windowSamples[i] - meanY;

  let templateEnergy = 0;
  for (let i = 0; i < L_t; i++) templateEnergy += template[i] * template[i];
  if (templateEnergy <= 1e-12) {
    return {
      detected: false,
      offsetSamples: null,
      offsetMs: null,
      peakCorr: 0,
      snrDb: 0,
      rmsLevel: 0,
      envelope: [],
    };
  }

  const prefixSq = new Float64Array(L_y + 1);
  for (let i = 0; i < L_y; i++) prefixSq[i + 1] = prefixSq[i] + y[i] * y[i];

  const N = nextPow2(L_y + L_t);
  const yRe = new Float64Array(N);
  const yIm = new Float64Array(N);
  const tRe = new Float64Array(N);
  const tIm = new Float64Array(N);

  for (let i = 0; i < L_y; i++) yRe[i] = y[i];
  for (let i = 0; i < L_t; i++) tRe[i] = template[i];

  fft(yRe, yIm, false);
  fft(tRe, tIm, false);

  const cRe = new Float64Array(N);
  const cIm = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    cRe[i] = yRe[i] * tRe[i] + yIm[i] * tIm[i];
    cIm[i] = yIm[i] * tRe[i] - yRe[i] * tIm[i];
  }
  fft(cRe, cIm, true);

  const validLen = L_y - L_t + 1;
  const normCorr = new Float64Array(validLen);
  const minWindowEnergy = L_t * 1e-9;

  let globalMaxAbs = 0;
  let globalMaxIdx = 0;
  for (let m = 0; m < validLen; m++) {
    const winEnergy = prefixSq[m + L_t] - prefixSq[m];
    if (winEnergy < minWindowEnergy) {
      normCorr[m] = 0;
      continue;
    }
    const r = cRe[m] / Math.sqrt(templateEnergy * winEnergy);
    normCorr[m] = r;
    const absR = Math.abs(r);
    if (absR > globalMaxAbs) {
      globalMaxAbs = absR;
      globalMaxIdx = m;
    }
  }

  if (globalMaxAbs < 0.05) {
    return {
      detected: false,
      offsetSamples: null,
      offsetMs: null,
      peakCorr: globalMaxAbs,
      snrDb: 0,
      rmsLevel: 0,
      envelope: [],
    };
  }

  // First-arrival direct-path selection
  const minSepSamples = Math.round(sampleRate * 0.003);
  const directLookback = Math.round(sampleRate * 0.06);
  const scanStart = Math.max(1, globalMaxIdx - directLookback);
  const scanEnd = Math.max(scanStart, globalMaxIdx - minSepSamples);
  let peakIdx = globalMaxIdx;
  const directThreshold = globalMaxAbs * 0.62;

  for (let m = scanStart; m < scanEnd; m++) {
    const v = Math.abs(normCorr[m]);
    if (
      v >= directThreshold &&
      v >= Math.abs(normCorr[m - 1]) &&
      v >= Math.abs(normCorr[m + 1])
    ) {
      let localBestIdx = m;
      let localBestVal = v;
      const localEnd = Math.min(scanEnd, m + minSepSamples);
      for (let k = m + 1; k < localEnd; k++) {
        const kv = Math.abs(normCorr[k]);
        if (kv > localBestVal) {
          localBestVal = kv;
          localBestIdx = k;
        }
      }
      peakIdx = localBestIdx;
      break;
    }
  }

  const peakAbs = Math.abs(normCorr[peakIdx]);

  let subSampleDelta = 0;
  if (peakIdx > 0 && peakIdx < validLen - 1) {
    const vPrev = Math.abs(normCorr[peakIdx - 1]);
    const vCurr = Math.abs(normCorr[peakIdx]);
    const vNext = Math.abs(normCorr[peakIdx + 1]);
    const denom = vPrev - 2 * vCurr + vNext;
    if (Math.abs(denom) > 1e-12) {
      subSampleDelta = Math.max(-0.5, Math.min(0.5, (0.5 * (vPrev - vNext)) / denom));
    }
  }
  const exactSamples = peakIdx + subSampleDelta;

  const guardSamples = Math.round(sampleRate * 0.015);
  let noiseSqSum = 0;
  let noiseCount = 0;
  for (let m = 0; m < validLen; m++) {
    if (Math.abs(m - peakIdx) > guardSamples) {
      noiseSqSum += normCorr[m] * normCorr[m];
      noiseCount++;
    }
  }
  const noiseRms = noiseCount > 0 ? Math.sqrt(noiseSqSum / noiseCount) : 1e-6;
  const snrDb = 20 * Math.log10(peakAbs / Math.max(noiseRms, 1e-9));

  const sigEnergy = prefixSq[peakIdx + L_t] - prefixSq[peakIdx];
  const sigRms = Math.sqrt(sigEnergy / L_t);

  const envBins = 90;
  const preSamples = Math.round(sampleRate * 0.03);
  const postSamples = Math.round(sampleRate * 0.06);
  const envStart = peakIdx - preSamples;
  const envTotal = preSamples + postSamples;
  const envelope = [];
  for (let b = 0; b < envBins; b++) {
    const s0 = Math.floor(envStart + (b * envTotal) / envBins);
    const s1 = Math.floor(envStart + ((b + 1) * envTotal) / envBins);
    let binMax = 0;
    for (let s = s0; s <= s1; s++) {
      if (s >= 0 && s < validLen) {
        const val = Math.abs(normCorr[s]);
        if (val > binMax) binMax = val;
      }
    }
    envelope.push(Number(binMax.toFixed(4)));
  }

  return {
    detected: peakAbs >= 0.12 && snrDb >= 4.0,
    offsetSamples: exactSamples,
    offsetMs: (exactSamples / sampleRate) * 1000,
    peakCorr: peakAbs,
    snrDb,
    rmsLevel: sigRms,
    envelope,
  };
}

function createPrng(seed = 20261213) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateTestSignalBuffers(mode, sampleRate) {
  const durationSec = 8;
  const len = Math.round(sampleRate * durationSec);
  const left = new Float32Array(len);
  const right = new Float32Array(len);

  if (mode === 'pink') {
    const rand = createPrng(20261213);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    const fade = Math.round(sampleRate * 0.02);
    for (let i = 0; i < len; i++) {
      const white = rand() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.06;
      b6 = white * 0.115926;

      let env = 1;
      if (i < fade) env = i / fade;
      else if (i > len - fade) env = (len - i) / fade;

      const val = pink * env;
      left[i] = val;
      right[i] = val;
    }
    return { left, right, durationSec };
  }

  // Default: 'click' — sharp 1 Hz alignment pulse + 0.5s subdivision
  for (let beat = 0; beat < 16; beat++) {
    const isMain = beat % 2 === 0;
    const startIdx = Math.round(beat * 0.5 * sampleRate);
    const clickLen = Math.round(sampleRate * 0.045);
    const freq = isMain ? 1800 : 950;
    const amp = isMain ? 0.85 : 0.32;
    for (let i = 0; i < clickLen && startIdx + i < len; i++) {
      const t = i / sampleRate;
      const env = Math.exp(-t * 140);
      const sample =
        amp *
        env *
        (Math.sin(2 * Math.PI * freq * t) * 0.7 +
          Math.sin(2 * Math.PI * freq * 2.1 * t) * 0.3);
      left[startIdx + i] += sample;
      right[startIdx + i] += sample;
    }
  }
  return { left, right, durationSec };
}
