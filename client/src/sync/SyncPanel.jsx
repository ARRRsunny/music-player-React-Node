import React, { useEffect, useRef, useState } from 'react';

function platformIcon(platform) {
  switch (platform) {
    case 'iPhone':
      return '📱';
    case 'iPad':
      return '📲';
    case 'Mac':
      return '💻';
    case 'Windows':
      return '🖥️';
    case 'Android':
      return '🤖';
    default:
      return '🔊';
  }
}

function ImpulseCanvas({ envelope = [], detected = false }) {
  const ref = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h - 7);
    ctx.lineTo(w, h - 7);
    ctx.stroke();

    if (!envelope.length) return;
    const maxVal = Math.max(0.2, ...envelope);
    ctx.strokeStyle = detected ? '#FA243C' : '#f59e0b';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    for (let i = 0; i < envelope.length; i++) {
      const x = (i / (envelope.length - 1)) * w;
      const norm = envelope[i] / maxVal;
      const y = h - 7 - norm * (h - 13);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }, [envelope, detected]);

  return <canvas ref={ref} className="sync-impulse-canvas" width={300} height={42} />;
}

export function SyncQrModal({ open, onClose, info }) {
  const [copiedUrl, setCopiedUrl] = useState('');
  if (!open) return null;

  const urls = info?.urls || [];
  const isHttps = info?.protocol === 'https';

  return (
    <div className="sync-modal-backdrop" onClick={onClose}>
      <div className="sync-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="sync-modal-header">
          <div>
            <h3>Connect Another Device</h3>
            <p className="sync-muted">
              Sign in with <strong>{info?.username || 'the same account'}</strong> on your Mac,
              Windows, iPad, or iPhone on the same Wi-Fi.
            </p>
          </div>
          <button type="button" className="icon-circle" onClick={onClose} title="Close">
            ✕
          </button>
        </div>

        {info?.qrDataUrl && (
          <div className="sync-qr-wrap">
            <img src={info.qrDataUrl} alt="Scan QR to open Music Player" />
          </div>
        )}

        <div className="sync-url-list">
          {urls.map((u) => (
            <div key={u} className="sync-url-row">
              <span>{u}</span>
              <button
                type="button"
                className="btn-pill"
                onClick={async () => {
                  try {
                    await navigator.clipboard?.writeText(u);
                    setCopiedUrl(u);
                    setTimeout(() => setCopiedUrl(''), 1500);
                  } catch {
                    // ignore
                  }
                }}
              >
                {copiedUrl === u ? 'Copied' : 'Copy'}
              </button>
            </div>
          ))}
        </div>

        <div className="sync-cert-note">
          {isHttps ? (
            <>
              <strong>HTTPS Active (Single Port {info?.port}):</strong> Accept the local certificate
              once on mobile browsers (<em>Show Details → Visit this website</em> on Safari, or{' '}
              <em>Advanced → Proceed</em> on Chrome/Edge).
              {info?.hasCert && (
                <div style={{ marginTop: 6 }}>
                  <a href="/sync/cert" className="sync-link">
                    Download local .crt certificate
                  </a>
                </div>
              )}
            </>
          ) : (
            <>
              <strong>Single-Port HTTP Mode (Port {info?.port}):</strong> All devices on Wi-Fi can
              join &amp; sync playback, and auto-calibration works with this host computer&apos;s
              microphone (<code>localhost</code>). To use a phone/iPad microphone over Wi-Fi, start
              with <code>MUSIC_PLAYER_HTTPS=true</code>.
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default function SyncPanel({
  username,
  myDeviceId,
  myDeviceName,
  wsConnected,
  replacedByTab,
  onReconnectTab,
  clockInfo,
  joinedSync,
  audioReady,
  hasMic,
  devices,
  transport,
  calProgress,
  calMicLevel,
  calResult,
  onToggleJoinSync,
  onEnableMic,
  onRenameDevice,
  onOpenQr,
  onUpdateDevice,
  onIdentifyDevice,
  onToggleTestMode,
  onResetAllCal,
  onStartAutoCal,
  onCancelAutoCal,
}) {
  const [selectedMicId, setSelectedMicId] = useState('');
  const [selectedSpeakers, setSelectedSpeakers] = useState({});
  const [passes, setPasses] = useState(2);
  const [levelMatch, setLevelMatch] = useState(true);

  useEffect(() => {
    if (!devices.length) return;
    if (!selectedMicId || !devices.some((d) => d.deviceId === selectedMicId)) {
      const preferred =
        devices.find((d) => d.hasMic) ||
        devices.find((d) => d.deviceId === myDeviceId) ||
        devices[0];
      if (preferred) setSelectedMicId(preferred.deviceId);
    }

    setSelectedSpeakers((prev) => {
      const next = { ...prev };
      for (const d of devices) {
        if (next[d.deviceId] === undefined) {
          next[d.deviceId] = true;
        }
      }
      return next;
    });
  }, [devices, myDeviceId, selectedMicId]);

  const anySolo = devices.some((d) => d.solo);
  const testMode = transport?.testMode || 'none';
  const syncedDevices = devices.filter((d) => d.joinedSync);
  const syncedCount = syncedDevices.length;
  const activeSongId = transport?.testMode === 'none' ? transport?.songId : null;
  const loadedCount =
    activeSongId !== null && activeSongId !== undefined
      ? syncedDevices.filter(
          (d) => d.loadStatus === 'loaded' && d.loadedSongId === activeSongId
        ).length
      : 0;

  const handleRunAutoCal = () => {
    const speakerIds = devices
      .filter((d) => selectedSpeakers[d.deviceId])
      .map((d) => d.deviceId);
    onStartAutoCal({
      micDeviceId: selectedMicId,
      speakerIds,
      passes,
      levelMatch,
    });
  };

  return (
    <div className="sync-panel">
      {/* Account Sync Header Card */}
      <div className="sync-card sync-hero">
        <div className="sync-hero-top">
          <div>
            <div className="sync-title-row">
              <span className={`sync-dot ${wsConnected ? 'online' : 'offline'}`} />
              <strong>Multi-Device Speaker Sync</strong>
              <span className="sync-pill-tag">@{username}</span>
            </div>
            <p className="sync-muted">
              {syncedCount} of {devices.length} connected device{devices.length === 1 ? '' : 's'}{' '}
              synced
              {activeSongId !== null && activeSongId !== undefined && syncedCount > 0
                ? ` · Song Loaded: ${loadedCount}/${syncedCount}`
                : ''}{' '}
              · {clockInfo?.locked ? `${clockInfo.rttMs.toFixed(1)} ms RTT` : 'Syncing clock…'}
            </p>
          </div>
          <div className="sync-hero-actions">
            <button
              type="button"
              className={`btn-pill ${joinedSync ? 'primary' : ''}`}
              onClick={onToggleJoinSync}
            >
              {joinedSync ? '✓ Synced (Leave)' : '🔊 Join Sync Group'}
            </button>
            <button type="button" className="btn-pill" onClick={onEnableMic}>
              {hasMic ? '✓ Mic Ready' : '🎙 Mic'}
            </button>
            <button type="button" className="btn-pill" onClick={onRenameDevice} title="Rename this device">
              {myDeviceName} ✎
            </button>
            <button type="button" className="btn-pill" onClick={onOpenQr}>
              + QR
            </button>
          </div>
        </div>

        <div className="sync-test-row">
          <span className="sync-section-mini">Manual Calibration Signal:</span>
          <button
            type="button"
            className={`btn-pill ${testMode === 'click' ? 'primary' : ''}`}
            onClick={() => onToggleTestMode(testMode === 'click' ? 'none' : 'click')}
            title="Play crisp synchronized clicks across synced devices"
          >
            ⏱ Sync Click
          </button>
          <button
            type="button"
            className={`btn-pill ${testMode === 'pink' ? 'primary' : ''}`}
            onClick={() => onToggleTestMode(testMode === 'pink' ? 'none' : 'pink')}
            title="Play correlated pink noise to align acoustic phase by ear"
          >
            〰 Phase Pink Noise
          </button>
          <button type="button" className="btn-pill" onClick={onResetAllCal}>
            Reset Delays
          </button>
        </div>

        {replacedByTab && (
          <div className="sync-warn-strip" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <span>
              Sync moved to another tab in this browser (prevents duplicate reconnect loops).
            </span>
            <button type="button" className="btn-pill primary" onClick={onReconnectTab}>
              Use This Tab
            </button>
          </div>
        )}

        {!audioReady && joinedSync && (
          <div className="sync-warn-strip">
            Audio output is suspended on this browser. Tap <strong>Play</strong> or re-toggle{' '}
            <strong>Join Sync Group</strong> to unlock speakers.
          </div>
        )}
      </div>

      {/* Connected Devices & Live Manual Calibration */}
      <div className="sync-section-head">
        <span>Devices Signed Into @{username} ({devices.length})</span>
        <span className="sync-muted">Adjust sliders live while music or click plays</span>
      </div>

      <div className="sync-devices-list">
        {devices.length === 0 ? (
          <div className="sync-empty">Connecting to account sync room…</div>
        ) : (
          devices.map((dev) => {
            const isSelf = dev.deviceId === myDeviceId;
            const effectiveMuted = dev.muted || (anySolo && !dev.solo);
            const totalSign = dev.totalDelayMs >= 0 ? '+' : '';
            const manualSign = dev.manualDelayMs >= 0 ? '+' : '';
            const gainPct = Math.round((dev.gain ?? 1) * 100);

            return (
              <div
                key={dev.deviceId}
                className={`sync-card sync-device-card ${isSelf ? 'is-self' : ''}`}
              >
                <div className="sync-dev-header">
                  <div className="sync-dev-id">
                    <span>{platformIcon(dev.platform)}</span>
                    <strong>{dev.name}</strong>
                    {isSelf && <span className="sync-pill-tag accent">THIS</span>}
                    <span className={`sync-pill-tag ${dev.joinedSync ? 'ok' : ''}`}>
                      {dev.joinedSync ? 'Synced' : 'Solo'}
                    </span>
                    {dev.joinedSync && activeSongId !== null && activeSongId !== undefined && (
                      <span
                        className={`sync-pill-tag ${
                          dev.loadStatus === 'loaded' && dev.loadedSongId === activeSongId
                            ? 'ok'
                            : dev.loadStatus === 'error'
                            ? 'err'
                            : 'loading'
                        }`}
                      >
                        {dev.loadStatus === 'loaded' && dev.loadedSongId === activeSongId
                          ? '✓ Song Loaded'
                          : dev.loadStatus === 'error'
                          ? '✕ Load Error'
                          : '⟳ Loading Song…'}
                      </span>
                    )}
                    {dev.hasMic && <span className="sync-pill-tag ok">🎙</span>}
                    <span className="sync-pill-tag">{dev.rttMs.toFixed(1)}ms</span>
                  </div>

                  <div className="sync-dev-btns">
                    <button
                      type="button"
                      className="sync-mini-btn"
                      onClick={() => onIdentifyDevice(dev.deviceId)}
                      title="Play chime on this speaker"
                    >
                      🔔
                    </button>
                    <button
                      type="button"
                      className={`sync-mini-btn ${effectiveMuted ? 'active' : ''}`}
                      onClick={() => onUpdateDevice(dev.deviceId, { muted: !dev.muted })}
                    >
                      {effectiveMuted ? 'Muted' : 'Mute'}
                    </button>
                    <button
                      type="button"
                      className={`sync-mini-btn ${dev.solo ? 'active' : ''}`}
                      onClick={() => onUpdateDevice(dev.deviceId, { solo: !dev.solo })}
                    >
                      Solo
                    </button>
                    <button
                      type="button"
                      className={`sync-mini-btn ${dev.polarity === -1 ? 'active' : ''}`}
                      onClick={() =>
                        onUpdateDevice(dev.deviceId, { polarity: dev.polarity === -1 ? 1 : -1 })
                      }
                      title="Invert speaker polarity 180°"
                    >
                      Ø
                    </button>
                  </div>
                </div>

                <div className="sync-dev-controls">
                  <div className="sync-delay-block">
                    <div className="sync-ctrl-label">
                      <span>
                        Delay (Auto +{dev.autoDelayMs.toFixed(1)} · Trim {manualSign}
                        {dev.manualDelayMs.toFixed(1)} ms)
                      </span>
                      <strong className="sync-mono">
                        {totalSign}
                        {dev.totalDelayMs.toFixed(1)} ms
                      </strong>
                    </div>
                    <input
                      type="range"
                      className="apple-slider"
                      min="-400"
                      max="400"
                      step="0.2"
                      value={dev.manualDelayMs}
                      onChange={(e) =>
                        onUpdateDevice(dev.deviceId, { manualDelayMs: parseFloat(e.target.value) })
                      }
                    />
                    <div className="sync-nudge-row">
                      {[-10, -1, -0.2, 0.2, 1, 10].map((delta) => (
                        <button
                          key={delta}
                          type="button"
                          className="sync-mini-btn"
                          onClick={() =>
                            onUpdateDevice(dev.deviceId, {
                              manualDelayMs: Number((dev.manualDelayMs + delta).toFixed(2)),
                            })
                          }
                        >
                          {delta > 0 ? `+${delta}` : delta}
                        </button>
                      ))}
                      <button
                        type="button"
                        className="sync-mini-btn"
                        onClick={() => onUpdateDevice(dev.deviceId, { resetCalibration: true })}
                      >
                        Reset
                      </button>
                    </div>
                  </div>

                  <div className="sync-gain-block">
                    <div className="sync-ctrl-label">
                      <span>Gain</span>
                      <strong className="sync-mono">
                        {gainPct}%{dev.autoGain !== 1 ? ` ×${dev.autoGain.toFixed(2)}` : ''}
                      </strong>
                    </div>
                    <input
                      type="range"
                      className="apple-slider"
                      min="0"
                      max="200"
                      step="1"
                      value={gainPct}
                      onChange={(e) =>
                        onUpdateDevice(dev.deviceId, { gain: parseFloat(e.target.value) / 100 })
                      }
                    />
                    <div className="sync-channel-row">
                      <span className="sync-muted">Channel</span>
                      <select
                        className="apple-select"
                        value={dev.channelMode}
                        onChange={(e) =>
                          onUpdateDevice(dev.deviceId, { channelMode: e.target.value })
                        }
                      >
                        <option value="stereo">Stereo (L+R)</option>
                        <option value="left">Left Only</option>
                        <option value="right">Right Only</option>
                        <option value="mono">Mono Sum</option>
                      </select>
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Automatic Microphone Calibration */}
      <div className="sync-card sync-cal-card">
        <div className="sync-section-head" style={{ marginBottom: 8 }}>
          <span>Auto Microphone Calibration</span>
          <span className="sync-muted">Play swept chirp &amp; align via mic</span>
        </div>

        <div className="sync-cal-grid">
          <div className="sync-field">
            <label>Listening Microphone Device</label>
            <select
              className="apple-select"
              value={selectedMicId}
              onChange={(e) => setSelectedMicId(e.target.value)}
            >
              {devices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.name}
                  {d.deviceId === myDeviceId ? ' (This Device)' : ''}
                  {d.hasMic ? ' ✓ Mic' : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="sync-field">
            <label>Passes</label>
            <select
              className="apple-select"
              value={passes}
              onChange={(e) => setPasses(parseInt(e.target.value, 10))}
            >
              <option value={1}>1 pass (Fast)</option>
              <option value={2}>2 passes (Recommended)</option>
              <option value={3}>3 passes (High precision)</option>
            </select>
          </div>
        </div>

        <div className="sync-cal-speakers">
          {devices.map((d) => (
            <label key={d.deviceId} className="sync-check-pill">
              <input
                type="checkbox"
                checked={Boolean(selectedSpeakers[d.deviceId])}
                onChange={(e) =>
                  setSelectedSpeakers((prev) => ({ ...prev, [d.deviceId]: e.target.checked }))
                }
              />
              <span>
                {platformIcon(d.platform)} {d.name}
              </span>
            </label>
          ))}
        </div>

        <div className="sync-cal-footer">
          <label className="sync-check-inline">
            <input
              type="checkbox"
              checked={levelMatch}
              onChange={(e) => setLevelMatch(e.target.checked)}
            />
            <span>Auto-level speaker volumes</span>
          </label>

          {!calProgress ? (
            <button
              type="button"
              className="btn-pill primary"
              onClick={handleRunAutoCal}
              disabled={devices.length < 1}
            >
              🎯 Start Auto-Calibration
            </button>
          ) : (
            <button type="button" className="btn-pill" onClick={onCancelAutoCal}>
              ✕ Cancel
            </button>
          )}
        </div>

        {calProgress && (
          <div className="sync-cal-progress">
            <div className="sync-ctrl-label">
              <strong>{calProgress.title}</strong>
              <span className="sync-mono">{calProgress.pct}%</span>
            </div>
            <div className="sync-progress-bar">
              <div className="sync-progress-fill" style={{ width: `${calProgress.pct}%` }} />
            </div>
            {calMicLevel !== null && (
              <div className="sync-mic-vu">
                <span>MIC</span>
                <div className="sync-progress-bar">
                  <div
                    className="sync-progress-fill mic"
                    style={{ width: `${Math.min(100, Math.round(Math.sqrt(calMicLevel) * 260))}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {calResult && (
          <div className="sync-cal-results">
            <div className="sync-ctrl-label">
              <strong>Acoustic Alignment Report</strong>
              <span className="sync-pill-tag ok">Spread: {calResult.spreadMs.toFixed(1)} ms</span>
            </div>
            {calResult.warnings?.length > 0 && (
              <div className="sync-warn-strip">
                {calResult.warnings.map((w, i) => (
                  <div key={i}>{w}</div>
                ))}
              </div>
            )}
            {calResult.speakers.map((sp) => (
              <div key={sp.deviceId} className="sync-result-row">
                <div className="sync-ctrl-label">
                  <strong>{sp.name}</strong>
                  <span className="sync-mono">
                    {sp.detected
                      ? `+${sp.autoDelayMs.toFixed(1)} ms · SNR ${sp.snrDb.toFixed(1)} dB · ×${sp.autoGain.toFixed(2)}`
                      : 'Not detected'}
                  </span>
                </div>
                <ImpulseCanvas envelope={sp.envelope} detected={sp.detected} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
