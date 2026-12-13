export class SyncClock {
  constructor(sendPingFn, onUpdateFn) {
    this.sendPingFn = sendPingFn;
    this.onUpdateFn = onUpdateFn;
    this.seq = 0;
    this.samples = [];
    this.clockOffsetMs = 0;
    this.rttMs = 0;
    this.locked = false;
    this._burstTimer = null;
    this._bgTimer = null;
    this._lastReportAt = 0;
  }

  reset() {
    this.samples = [];
    this.locked = false;
    this.stop();
  }

  start() {
    this.stop();
    this.runBurst(16, 60);
    this._bgTimer = setInterval(() => {
      this.runBurst(3, 80);
    }, 4500);
  }

  stop() {
    if (this._burstTimer) {
      clearInterval(this._burstTimer);
      this._burstTimer = null;
    }
    if (this._bgTimer) {
      clearInterval(this._bgTimer);
      this._bgTimer = null;
    }
  }

  runBurst(count, intervalMs) {
    let sent = 0;
    if (this._burstTimer) clearInterval(this._burstTimer);
    const fire = () => {
      this.seq += 1;
      this.sendPingFn({
        type: 'ping',
        seq: this.seq,
        clientSendTime: performance.now(),
      });
      sent += 1;
      if (sent >= count && this._burstTimer) {
        clearInterval(this._burstTimer);
        this._burstTimer = null;
      }
    };
    fire();
    if (count > 1) {
      this._burstTimer = setInterval(fire, intervalMs);
    }
  }

  handlePong(msg) {
    const t3 = performance.now();
    const t0 = msg.clientSendTime;
    const t1 = msg.serverRecvTime;
    const t2 = msg.serverSendTime;

    const rtt = Math.max(0, t3 - t0 - (t2 - t1));
    const offset = (t1 - t0 + (t2 - t3)) / 2;

    this.samples.push({ rtt, offset, ts: t3 });
    if (this.samples.length > 28) {
      this.samples.shift();
    }

    const sorted = [...this.samples].sort((a, b) => a.rtt - b.rtt);
    const keepCount = Math.max(1, Math.min(sorted.length, Math.ceil(sorted.length * 0.35)));
    const best = sorted.slice(0, keepCount);

    const offsets = best.map((s) => s.offset).sort((a, b) => a - b);
    const medianOffset = offsets[Math.floor(offsets.length / 2)];
    const medianRtt = best[Math.floor(best.length / 2)].rtt;

    if (!this.locked) {
      this.clockOffsetMs = medianOffset;
      if (this.samples.length >= 4) this.locked = true;
    } else {
      const diff = medianOffset - this.clockOffsetMs;
      if (Math.abs(diff) > 40) {
        this.clockOffsetMs = medianOffset;
      } else {
        this.clockOffsetMs += diff * 0.25;
      }
    }
    this.rttMs = medianRtt;

    if (t3 - this._lastReportAt > 1500 && this.onUpdateFn) {
      this._lastReportAt = t3;
      this.onUpdateFn({
        clockOffsetMs: this.clockOffsetMs,
        rttMs: this.rttMs,
        locked: this.locked,
      });
    }
  }

  nowServerMs() {
    return performance.now() + this.clockOffsetMs;
  }

  serverTimeToPerfTime(serverMs) {
    return serverMs - this.clockOffsetMs;
  }
}
