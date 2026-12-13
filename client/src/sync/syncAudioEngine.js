import {
  generateCalibrationChirp,
  detectChirpInWindow,
  generateTestSignalBuffers,
} from './dsp.js';
import { isIOSDevice, isMobileDevice, createSilentWavBlobUrl } from './deviceDetect.js';

const BASE_DELAY_SEC = 0.6;
const MAX_DELAY_SEC = 1.6;

const WORKLET_CODE = `
  class SyncRecorderProcessor extends AudioWorkletProcessor {
    process(inputs) {
      const input = inputs[0];
      if (input && input[0] && input[0].length > 0) {
        const copy = new Float32Array(input[0].length);
        copy.set(input[0]);
        this.port.postMessage(copy, [copy.buffer]);
      }
      return true;
    }
  }
  registerProcessor('mp-sync-recorder', SyncRecorderProcessor);
`;

export class SyncAudioEngine {
  constructor(syncClock) {
    this.syncClock = syncClock;
    this.ctx = null;
    this.isReady = false;
    this.wakeLock = null;

    // Graph nodes
    this.inputNode = null;
    this.splitter = null;
    this.merger = null;
    this.routeGains = null;
    this.polarityNode = null;
    this.filters = { bass: null, mid: null, treble: null };
    this.deviceGainNode = null;
    this.delayNode = null;
    this.volumeNode = null;
    this.analyserNode = null;
    this.keepaliveOsc = null;
    this.iosKeepAliveAudio = null;
    this.iosSilentWavUrl = null;
    this._visibilityHandler = null;
    this._isIOS = isIOSDevice();
    this._isMobile = isMobileDevice();
    this._maxCacheEntries = this._isMobile ? 1 : 4;

    // Decoded PCM LRU cache (key -> AudioBuffer)
    this.bufferCache = new Map();
    this.currentBuffer = null;
    this.currentBufferKey = null;

    // Active playback source
    this.activeSource = null;
    this.activeSourceInfo = null;
    this.playbackWatchTimer = null;
    this.onTrackEnded = null;

    // Calibration chirp cache
    this.chirpBuffer = null;

    // DSP parameters
    this.params = {
      totalDelayMs: 0,
      gain: 1,
      autoGain: 1,
      channelMode: 'stereo',
      polarity: 1,
      effectiveMuted: false,
      localVolume: 1,
      localMuted: false,
      eq: { bass: 0, mid: 0, treble: 0 },
    };

    // Mic capture state
    this.micStream = null;
    this.micSource = null;
    this.micProcessor = null;
    this.micZeroGain = null;
    this.micChunks = [];
    this.micSampleCount = 0;
    this.recStartServerTimeMs = null;
    this.workletLoaded = false;
    this.onMicLevel = null;
  }

  async unlock() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });
      this._buildGraph();

      // Auto-resume on iOS 'interrupted' / 'suspended' transitions while playing
      this.ctx.onstatechange = () => {
        if (
          this.ctx &&
          (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') &&
          this.activeSource
        ) {
          this.ctx.resume().catch(() => {});
        }
      };

      if (!this._visibilityHandler && typeof document !== 'undefined') {
        this._visibilityHandler = () => {
          if (document.visibilityState === 'visible' && this.isReady) {
            this._requestWakeLock();
            if (this.ctx && (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted')) {
              this.ctx.resume().catch(() => {});
            }
          }
        };
        document.addEventListener('visibilitychange', this._visibilityHandler);
      }
    }

    if ('audioSession' in navigator) {
      try {
        navigator.audioSession.type = 'playback';
      } catch {
        // ignore unsupported Safari versions
      }
    }

    if (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') {
      await this.ctx.resume();
    }

    // 1-sample silent unlock for iOS Safari
    const silent = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
    const src = this.ctx.createBufferSource();
    src.buffer = silent;
    src.connect(this.ctx.destination);
    src.start(0);

    // On iOS/iPadOS, anchor an HTML <audio playsInline loop> element playing silent WAV
    // so iOS treats the tab as an active background media player on screen lock.
    if (this._isIOS && !this.iosKeepAliveAudio) {
      try {
        this.iosSilentWavUrl = createSilentWavBlobUrl();
        const keepAudio = new Audio(this.iosSilentWavUrl);
        keepAudio.loop = true;
        keepAudio.playsInline = true;
        keepAudio.setAttribute('playsinline', '');
        keepAudio.setAttribute('webkit-playsinline', '');
        keepAudio.preload = 'auto';
        keepAudio.volume = 0.01;
        this.iosKeepAliveAudio = keepAudio;
        keepAudio.play().catch(() => {});
      } catch {
        // optional fallback
      }
    }

    if (!this.keepaliveOsc) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.frequency.value = 30;
      g.gain.value = 0.000005;
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.start();
      this.keepaliveOsc = osc;
    }

    this._requestWakeLock();
    this.isReady = this.ctx.state === 'running';
    return this.isReady;
  }

  async _requestWakeLock() {
    if ('wakeLock' in navigator && !this.wakeLock) {
      try {
        this.wakeLock = await navigator.wakeLock.request('screen');
        this.wakeLock.addEventListener('release', () => {
          this.wakeLock = null;
        });
      } catch {
        // optional
      }
    }
  }

  _buildGraph() {
    const ctx = this.ctx;
    this.inputNode = ctx.createGain();
    this.inputNode.channelCount = 2;
    this.inputNode.channelCountMode = 'explicit';

    this.splitter = ctx.createChannelSplitter(2);
    this.merger = ctx.createChannelMerger(2);
    this.routeGains = {
      ll: ctx.createGain(),
      rl: ctx.createGain(),
      lr: ctx.createGain(),
      rr: ctx.createGain(),
    };

    this.inputNode.connect(this.splitter);
    this.splitter.connect(this.routeGains.ll, 0);
    this.splitter.connect(this.routeGains.lr, 0);
    this.splitter.connect(this.routeGains.rl, 1);
    this.splitter.connect(this.routeGains.rr, 1);

    this.routeGains.ll.connect(this.merger, 0, 0);
    this.routeGains.rl.connect(this.merger, 0, 0);
    this.routeGains.lr.connect(this.merger, 0, 1);
    this.routeGains.rr.connect(this.merger, 0, 1);

    this.polarityNode = ctx.createGain();

    const bass = ctx.createBiquadFilter();
    bass.type = 'lowshelf';
    bass.frequency.value = 200;

    const mid = ctx.createBiquadFilter();
    mid.type = 'peaking';
    mid.frequency.value = 1000;

    const treble = ctx.createBiquadFilter();
    treble.type = 'highshelf';
    treble.frequency.value = 3200;

    this.filters = { bass, mid, treble };
    this.deviceGainNode = ctx.createGain();
    this.delayNode = ctx.createDelay(MAX_DELAY_SEC);
    this.delayNode.delayTime.value = BASE_DELAY_SEC;

    this.volumeNode = ctx.createGain();
    this.analyserNode = ctx.createAnalyser();
    this.analyserNode.fftSize = 64;

    this.merger.connect(this.polarityNode);
    this.polarityNode.connect(bass);
    bass.connect(mid);
    mid.connect(treble);
    treble.connect(this.deviceGainNode);
    this.deviceGainNode.connect(this.delayNode);
    this.delayNode.connect(this.volumeNode);
    this.volumeNode.connect(this.analyserNode);
    this.analyserNode.connect(ctx.destination);

    this.applyParams(this.params);
  }

  applyParams(patch) {
    this.params = { ...this.params, ...patch };
    if (!this.ctx) return;
    const now = this.ctx.currentTime;

    const mode = this.params.channelMode || 'stereo';
    const matrix =
      {
        stereo: { ll: 1, rl: 0, lr: 0, rr: 1 },
        left: { ll: 1, rl: 0, lr: 1, rr: 0 },
        right: { ll: 0, rl: 1, lr: 0, rr: 1 },
        mono: { ll: 0.5, rl: 0.5, lr: 0.5, rr: 0.5 },
      }[mode] || { ll: 1, rl: 0, lr: 0, rr: 1 };

    for (const k of ['ll', 'rl', 'lr', 'rr']) {
      this.routeGains[k].gain.setTargetAtTime(matrix[k], now, 0.01);
    }

    this.polarityNode.gain.setTargetAtTime(this.params.polarity === -1 ? -1 : 1, now, 0.01);

    if (this.params.eq) {
      this.filters.bass.gain.setTargetAtTime(this.params.eq.bass || 0, now, 0.02);
      this.filters.mid.gain.setTargetAtTime(this.params.eq.mid || 0, now, 0.02);
      this.filters.treble.gain.setTargetAtTime(this.params.eq.treble || 0, now, 0.02);
    }

    const devGain = this.params.effectiveMuted
      ? 0
      : Math.max(0, Math.min(3.0, (this.params.gain ?? 1) * (this.params.autoGain ?? 1)));
    this.deviceGainNode.gain.setTargetAtTime(devGain, now, 0.015);

    const delaySec = Math.max(
      0,
      Math.min(MAX_DELAY_SEC - 0.02, BASE_DELAY_SEC + (this.params.totalDelayMs || 0) / 1000)
    );
    this.delayNode.delayTime.setTargetAtTime(delaySec, now, 0.015);

    const masterVol = this.params.localMuted ? 0 : Math.max(0, Math.min(1.5, this.params.localVolume ?? 1));
    this.volumeNode.gain.setTargetAtTime(masterVol, now, 0.015);
  }

  serverTimeToAudioTime(serverMs) {
    if (!this.ctx) return 0;
    const targetPerfMs = this.syncClock.serverTimeToPerfTime(serverMs);
    let refAudioTime = this.ctx.currentTime;
    let refPerfMs = performance.now();

    if (typeof this.ctx.getOutputTimestamp === 'function') {
      try {
        const ts = this.ctx.getOutputTimestamp();
        if (ts && ts.performanceTime > 0 && Number.isFinite(ts.contextTime)) {
          refAudioTime = ts.contextTime;
          refPerfMs = ts.performanceTime;
        }
      } catch {
        // fallback
      }
    }

    return refAudioTime + (targetPerfMs - refPerfMs) / 1000;
  }

  async loadDecodedArrayBuffer(cacheKey, arrayBuffer) {
    if (!this.ctx) await this.unlock();
    if (this.bufferCache.has(cacheKey)) {
      const existing = this.bufferCache.get(cacheKey);
      this.currentBuffer = existing;
      this.currentBufferKey = cacheKey;
      return existing.duration;
    }

    // On mobile/iOS, evict old decoded FLAC buffers BEFORE decoding the next one to avoid RAM pressure
    if (this._maxCacheEntries <= 1 && this.bufferCache.size > 0) {
      for (const k of Array.from(this.bufferCache.keys())) {
        if (k !== cacheKey && !k.startsWith('test:')) {
          this.bufferCache.delete(k);
        }
      }
    }

    const copy = arrayBuffer.slice(0);
    const decoded = await this.ctx.decodeAudioData(copy);
    this.bufferCache.set(cacheKey, decoded);
    while (this.bufferCache.size > this._maxCacheEntries) {
      const oldestKey = this.bufferCache.keys().next().value;
      if (oldestKey === cacheKey) break;
      this.bufferCache.delete(oldestKey);
    }
    this.currentBuffer = decoded;
    this.currentBufferKey = cacheKey;
    return decoded.duration;
  }

  hasCached(cacheKey) {
    return this.bufferCache.has(cacheKey);
  }

  selectCached(cacheKey) {
    const buf = this.bufferCache.get(cacheKey);
    if (!buf) return 0;
    this.currentBuffer = buf;
    this.currentBufferKey = cacheKey;
    return buf.duration;
  }

  async loadTestSignal(mode) {
    if (!this.ctx) await this.unlock();
    const key = `test:${mode}`;
    if (this.bufferCache.has(key)) {
      return this.selectCached(key);
    }
    const { left, right } = generateTestSignalBuffers(mode, this.ctx.sampleRate);
    const buf = this.ctx.createBuffer(2, left.length, this.ctx.sampleRate);
    buf.copyToChannel(left, 0);
    buf.copyToChannel(right, 1);
    this.bufferCache.set(key, buf);
    this.currentBuffer = buf;
    this.currentBufferKey = key;
    return buf.duration;
  }

  stopPlayback() {
    if (this.playbackWatchTimer) {
      clearInterval(this.playbackWatchTimer);
      this.playbackWatchTimer = null;
    }
    if (this.activeSource) {
      try {
        this.activeSource.onended = null;
        this.activeSource.stop();
        this.activeSource.disconnect();
      } catch {
        // ignore
      }
      this.activeSource = null;
    }
    this.activeSourceInfo = null;
  }

  schedulePlayback(transport) {
    if (!this.ctx || !this.currentBuffer || !this.isReady) return;
    if (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') {
      this.ctx.resume().catch(() => {});
    }
    if (this.iosKeepAliveAudio && this.iosKeepAliveAudio.paused) {
      this.iosKeepAliveAudio.play().catch(() => {});
    }
    this.stopPlayback();
    if (transport.status !== 'playing') return;

    const duration = this.currentBuffer.duration;
    if (!duration || duration <= 0) return;

    const isTest = transport.testMode && transport.testMode !== 'none';
    const loop = isTest || transport.playbackMode === 'loop';
    const baseRate = isTest ? 1 : Math.max(0.5, Math.min(2.0, transport.speed || 1));

    const targetAudioTime = this.serverTimeToAudioTime(transport.startServerTimeMs);
    let sourceStartAudioTime = targetAudioTime - BASE_DELAY_SEC;
    let offsetSec = Math.max(0, transport.positionSec || 0);

    const nowAudio = this.ctx.currentTime;
    if (sourceStartAudioTime < nowAudio + 0.04) {
      const catchupTime = nowAudio + 0.08;
      const deltaSec = (catchupTime - sourceStartAudioTime) * baseRate;
      sourceStartAudioTime = catchupTime;
      offsetSec += deltaSec;
    }

    if (loop) {
      offsetSec = offsetSec % duration;
    } else if (offsetSec >= duration - 0.05) {
      return;
    }

    const source = this.ctx.createBufferSource();
    source.buffer = this.currentBuffer;
    source.loop = loop;
    source.playbackRate.value = baseRate;
    source.connect(this.inputNode);

    const epoch = transport.epoch;
    if (!loop) {
      source.onended = () => {
        if (this.activeSource === source) {
          this.stopPlayback();
          if (this.onTrackEnded) this.onTrackEnded(epoch);
        }
      };
    }

    source.start(sourceStartAudioTime, offsetSec);

    this.activeSource = source;
    this.activeSourceInfo = {
      sourceStartAudioTime,
      initialOffsetSec: offsetSec,
      durationSec: duration,
      loop,
      baseRate,
      startServerTimeMs: transport.startServerTimeMs,
      transportPositionSec: transport.positionSec || 0,
      trackedBufferSec: offsetSec,
      lastCheckAudioTime: sourceStartAudioTime,
      currentRate: baseRate,
    };

    this.playbackWatchTimer = setInterval(() => this._checkDrift(), 300);
  }

  _checkDrift() {
    if (!this.activeSource || !this.activeSourceInfo || !this.ctx) return;
    const info = this.activeSourceInfo;
    const nowAudio = this.ctx.currentTime;
    if (nowAudio < info.sourceStartAudioTime + 0.25) return;

    const dt = Math.max(0, nowAudio - info.lastCheckAudioTime);
    info.trackedBufferSec += dt * info.currentRate;
    info.lastCheckAudioTime = nowAudio;

    const nowServerMs = this.syncClock.nowServerMs();
    const expectedSecRaw =
      info.transportPositionSec +
      ((nowServerMs - info.startServerTimeMs) / 1000) * info.baseRate;
    const actualSecRaw = info.trackedBufferSec - BASE_DELAY_SEC * info.baseRate;

    let driftSec = expectedSecRaw - actualSecRaw;
    if (info.loop && info.durationSec > 0) {
      const mod = ((driftSec % info.durationSec) + info.durationSec) % info.durationSec;
      driftSec = mod > info.durationSec / 2 ? mod - info.durationSec : mod;
    }

    const driftMs = driftSec * 1000;
    if (Math.abs(driftMs) < 1.2) {
      if (info.currentRate !== info.baseRate) {
        info.currentRate = info.baseRate;
        this.activeSource.playbackRate.setValueAtTime(info.baseRate, nowAudio);
      }
    } else if (Math.abs(driftMs) < 55) {
      const factor = 1 + Math.max(-0.0025, Math.min(0.0025, driftSec * 0.12));
      const trimmed = info.baseRate * factor;
      info.currentRate = trimmed;
      this.activeSource.playbackRate.setValueAtTime(trimmed, nowAudio);
    }
  }

  getEstimatedPositionSec(transport) {
    if (!transport) return 0;
    if (transport.status !== 'playing') return transport.positionSec || 0;
    const dur = this.currentBuffer ? this.currentBuffer.duration : 0;
    const rate = transport.testMode && transport.testMode !== 'none' ? 1 : transport.speed || 1;
    const elapsed =
      Math.max(0, (this.syncClock.nowServerMs() - transport.startServerTimeMs) / 1000) * rate;
    let pos = (transport.positionSec || 0) + elapsed;
    const loop = (transport.testMode && transport.testMode !== 'none') || transport.playbackMode === 'loop';
    if (dur > 0 && loop) {
      pos = pos % dur;
    } else if (dur > 0) {
      pos = Math.min(dur, pos);
    }
    return pos;
  }

  getDurationSec() {
    return this.currentBuffer ? this.currentBuffer.duration : 0;
  }

  playIdentifyTone(startServerTimeMs) {
    if (!this.ctx || !this.isReady) return;
    const t0 = Math.max(
      this.ctx.currentTime + 0.02,
      this.serverTimeToAudioTime(startServerTimeMs)
    );
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, t0);
    osc.frequency.setValueAtTime(1174.66, t0 + 0.14);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(0.35, t0 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.36);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(t0);
    osc.stop(t0 + 0.38);
  }

  scheduleCalibrationChirps(slots) {
    if (!this.ctx || !this.isReady) return;
    if (!this.chirpBuffer || this.chirpBuffer.sampleRate !== this.ctx.sampleRate) {
      const samples = generateCalibrationChirp(this.ctx.sampleRate, 0.3, 250, 5500, 0.8);
      const buf = this.ctx.createBuffer(1, samples.length, this.ctx.sampleRate);
      buf.copyToChannel(samples, 0);
      this.chirpBuffer = buf;
    }

    for (const slot of slots) {
      const startAt = Math.max(
        this.ctx.currentTime + 0.02,
        this.serverTimeToAudioTime(slot.scheduledServerTimeMs)
      );
      const src = this.ctx.createBufferSource();
      src.buffer = this.chirpBuffer;
      const g = this.ctx.createGain();
      g.gain.value = 0.75;
      src.connect(g);
      g.connect(this.ctx.destination);
      src.start(startAt);
    }
  }

  async testMicrophonePermission() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Microphone access requires HTTPS on LAN devices.');
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
      },
    });
    stream.getTracks().forEach((t) => t.stop());
    return true;
  }

  async startCalibrationRecording(onLevelFn) {
    if (!this.ctx) await this.unlock();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Microphone access requires HTTPS on LAN devices.');
    }

    this.stopCalibrationRecording();
    this.onMicLevel = onLevelFn || null;
    this.micChunks = [];
    this.micSampleCount = 0;
    this.recStartServerTimeMs = null;

    this.micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
      },
    });

    this.micSource = this.ctx.createMediaStreamSource(this.micStream);
    this.micZeroGain = this.ctx.createGain();
    this.micZeroGain.gain.value = 0;

    const handleChunk = (floatChunk) => {
      if (this.recStartServerTimeMs === null) {
        const durationMs = (floatChunk.length / this.ctx.sampleRate) * 1000;
        this.recStartServerTimeMs = this.syncClock.nowServerMs() - durationMs;
      }
      this.micChunks.push(floatChunk);
      this.micSampleCount += floatChunk.length;

      if (this.onMicLevel) {
        let sq = 0;
        for (let i = 0; i < floatChunk.length; i++) sq += floatChunk[i] * floatChunk[i];
        this.onMicLevel(Math.sqrt(sq / floatChunk.length));
      }
    };

    if (this.ctx.audioWorklet) {
      if (!this.workletLoaded) {
        const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        await this.ctx.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);
        this.workletLoaded = true;
      }
      const node = new AudioWorkletNode(this.ctx, 'mp-sync-recorder');
      node.port.onmessage = (e) => handleChunk(e.data);
      this.micSource.connect(node);
      node.connect(this.micZeroGain);
      this.micZeroGain.connect(this.ctx.destination);
      this.micProcessor = node;
    } else {
      const proc = this.ctx.createScriptProcessor(2048, 1, 1);
      proc.onaudioprocess = (e) => {
        handleChunk(new Float32Array(e.inputBuffer.getChannelData(0)));
      };
      this.micSource.connect(proc);
      proc.connect(this.micZeroGain);
      this.micZeroGain.connect(this.ctx.destination);
      this.micProcessor = proc;
    }

    return { sampleRate: this.ctx.sampleRate };
  }

  stopCalibrationRecording() {
    if (this.micProcessor) {
      try {
        this.micProcessor.disconnect();
      } catch {
        // ignore
      }
      this.micProcessor = null;
    }
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {
        // ignore
      }
      this.micSource = null;
    }
    if (this.micZeroGain) {
      try {
        this.micZeroGain.disconnect();
      } catch {
        // ignore
      }
      this.micZeroGain = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
    this.onMicLevel = null;
  }

  analyzeCalibrationRecording(slots) {
    const sampleRate = this.ctx ? this.ctx.sampleRate : 48000;
    const total = this.micSampleCount;
    const full = new Float32Array(total);
    let offset = 0;
    for (const c of this.micChunks) {
      full.set(c, offset);
      offset += c.length;
    }
    const recStartMs = this.recStartServerTimeMs ?? this.syncClock.nowServerMs();
    this.stopCalibrationRecording();
    this.micChunks = [];
    this.micSampleCount = 0;

    const template = generateCalibrationChirp(sampleRate, 0.3, 250, 5500, 0.8);
    const results = [];

    for (const slot of slots) {
      const expectedStartSec = (slot.scheduledServerTimeMs - recStartMs) / 1000;
      const winStartSample = Math.max(0, Math.round((expectedStartSec - 0.18) * sampleRate));
      const winEndSample = Math.min(total, Math.round((expectedStartSec + 0.9) * sampleRate));

      if (winEndSample - winStartSample <= template.length + 32) {
        results.push({
          slotIndex: slot.slotIndex,
          deviceId: slot.deviceId,
          passIndex: slot.passIndex,
          arrivalMs: null,
          peakCorr: 0,
          snrDb: 0,
          rmsLevel: 0,
          envelope: [],
        });
        continue;
      }

      const slice = full.subarray(winStartSample, winEndSample);
      const det = detectChirpInWindow(slice, sampleRate, template);
      if (!det.detected) {
        results.push({
          slotIndex: slot.slotIndex,
          deviceId: slot.deviceId,
          passIndex: slot.passIndex,
          arrivalMs: null,
          peakCorr: det.peakCorr,
          snrDb: det.snrDb,
          rmsLevel: det.rmsLevel,
          envelope: det.envelope,
        });
        continue;
      }

      const detectedSampleInRec = winStartSample + det.offsetSamples;
      const detectedTimeRelRecMs = (detectedSampleInRec / sampleRate) * 1000;
      const scheduledRelRecMs = slot.scheduledServerTimeMs - recStartMs;
      const arrivalMs = detectedTimeRelRecMs - scheduledRelRecMs;

      results.push({
        slotIndex: slot.slotIndex,
        deviceId: slot.deviceId,
        passIndex: slot.passIndex,
        arrivalMs: Number(arrivalMs.toFixed(3)),
        peakCorr: Number(det.peakCorr.toFixed(3)),
        snrDb: Number(det.snrDb.toFixed(1)),
        rmsLevel: det.rmsLevel,
        envelope: det.envelope,
      });
    }

    return results;
  }

  destroy() {
    this.stopPlayback();
    this.stopCalibrationRecording();
    if (this._visibilityHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this._visibilityHandler);
      this._visibilityHandler = null;
    }
    if (this.iosKeepAliveAudio) {
      try {
        this.iosKeepAliveAudio.pause();
        this.iosKeepAliveAudio.removeAttribute('src');
        this.iosKeepAliveAudio.load();
      } catch {}
      this.iosKeepAliveAudio = null;
    }
    if (this.iosSilentWavUrl) {
      try {
        URL.revokeObjectURL(this.iosSilentWavUrl);
      } catch {}
      this.iosSilentWavUrl = null;
    }
    if (this.keepaliveOsc) {
      try {
        this.keepaliveOsc.stop();
      } catch {
        // ignore
      }
      this.keepaliveOsc = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.isReady = false;
  }
}
