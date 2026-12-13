import React, { useState, useEffect, useRef, useCallback } from 'react';
import { SyncClock } from './sync/syncClock.js';
import { SyncAudioEngine } from './sync/syncAudioEngine.js';
import SyncPanel, { SyncQrModal } from './sync/SyncPanel.jsx';
import MobilePlayer from './mobile/MobilePlayer.jsx';
import { isIOSDevice, isMobileDevice } from './sync/deviceDetect.js';

const DEFAULT_COVER = 'https://raw.githubusercontent.com/ARRRsunny/music-player/main/assets/defapic.png';

function getOrCreateSyncDeviceId() {
  let id = localStorage.getItem('mp_sync_device_id');
  if (!id) {
    id =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : 'dev-' + Math.random().toString(36).slice(2, 11);
    localStorage.setItem('mp_sync_device_id', id);
  }
  return id;
}

function detectClientPlatform() {
  const ua = navigator.userAgent || '';
  let platform = 'Desktop';
  if (/iPhone/i.test(ua)) platform = 'iPhone';
  else if (/iPad/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
    platform = 'iPad';
  } else if (/Android/i.test(ua)) platform = 'Android';
  else if (/Mac/i.test(ua)) platform = 'Mac';
  else if (/Win/i.test(ua)) platform = 'Windows';
  else if (/Linux/i.test(ua)) platform = 'Linux';

  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/Chrome|CriOS/i.test(ua)) browser = 'Chrome';
  else if (/Firefox|FxiOS/i.test(ua)) browser = 'Firefox';
  else if (/Safari/i.test(ua)) browser = 'Safari';

  return { platform, browser };
}

function formatTime(sec) {
  if (!sec || isNaN(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

function hexToUint8Array(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
  }
  return bytes;
}

function buildShuffledQueue(ids, anchorSongId = null) {
  const pool = ids.filter((id) => id !== anchorSongId);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  if (anchorSongId !== null && ids.includes(anchorSongId)) {
    pool.unshift(anchorSongId);
  }
  return pool;
}

export default function App() {
  // Authentication state
  const [authenticated, setAuthenticated] = useState(false);
  const [username, setUsername] = useState('');
  const [authMode, setAuthMode] = useState('login');
  const [authForm, setAuthForm] = useState(() => ({
    username: '',
    password: '',
    invite_code: '',
    remember_me: localStorage.getItem('mp_remember_me') !== 'false',
  }));
  const [authError, setAuthError] = useState('');
  const csrfTokenRef = useRef('');

  // Theme & UI Popovers
  const [theme, setTheme] = useState(() => localStorage.getItem('mp_theme') || 'dark');
  const [isMobileUi, setIsMobileUi] = useState(() => isMobileDevice());
  const isIOSRef = useRef(isIOSDevice());
  const [eqOpen, setEqOpen] = useState(false);
  const [pickerState, setPickerState] = useState({ open: false, songId: null, left: 0, top: 0 });
  const [queuedFeedbackId, setQueuedFeedbackId] = useState(null);

  // Library & Playlists
  const [songs, setSongs] = useState([]);
  const [playlists, setPlaylists] = useState([]);
  const [selectedPlaylistId, setSelectedPlaylistId] = useState('favorites');
  const [activeTab, setActiveTab] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Queue & Playback State
  const [playbackQueue, setPlaybackQueue] = useState([]);
  const [shuffledQueue, setShuffledQueue] = useState([]);
  const [playbackContextName, setPlaybackContextName] = useState('Library');
  const [upNextQueue, setUpNextQueue] = useState([]);
  const [playHistory, setPlayHistory] = useState([]);

  const [currentSongId, setCurrentSongId] = useState(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoadingSong, setIsLoadingSong] = useState(false);
  const [playbackMode, setPlaybackMode] = useState('queue');
  const [coverUrl, setCoverUrl] = useState(DEFAULT_COVER);

  // Scrubber & Audio Controls
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedPct, setBufferedPct] = useState(0);
  const [volume, setVolume] = useState(() => {
    const saved = parseFloat(localStorage.getItem('mp_volume'));
    return !isNaN(saved) ? saved : 1;
  });
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [sleepTimer, setSleepTimer] = useState('0');
  const [eqGains, setEqGains] = useState({ bass: 0, mid: 0, treble: 0 });

  // Lyrics State
  const [lyricsLines, setLyricsLines] = useState([
    { text: 'Lyrics will appear here in sync with your music.', time: null, synced: true },
  ]);
  const [activeLyricIdx, setActiveLyricIdx] = useState(0);

  // Multi-Device Account Sync State
  const myDeviceIdRef = useRef(getOrCreateSyncDeviceId());
  const platformInfoRef = useRef(detectClientPlatform());
  const [myDeviceName, setMyDeviceName] = useState(
    () =>
      localStorage.getItem('mp_sync_device_name') ||
      `${platformInfoRef.current.platform} (${platformInfoRef.current.browser})`
  );
  const [syncWsConnected, setSyncWsConnected] = useState(false);
  const [syncReplacedByTab, setSyncReplacedByTab] = useState(false);
  const [syncReconnectNonce, setSyncReconnectNonce] = useState(0);
  const [syncClockInfo, setSyncClockInfo] = useState({ locked: false, rttMs: 0, clockOffsetMs: 0 });
  const [joinedSync, setJoinedSync] = useState(false);
  const [syncAudioReady, setSyncAudioReady] = useState(false);
  const [syncHasMic, setSyncHasMic] = useState(false);
  const [syncDevices, setSyncDevices] = useState([]);
  const [syncTransport, setSyncTransport] = useState(null);
  const [calProgress, setCalProgress] = useState(null);
  const [calMicLevel, setCalMicLevel] = useState(null);
  const [calResult, setCalResult] = useState(null);
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [qrInfo, setQrInfo] = useState(null);

  // Refs for Audio & Web Audio API
  const audioRef = useRef(null);
  const audioCtxRef = useRef(null);
  const analyserRef = useRef(null);
  const filtersRef = useRef({ bass: null, mid: null, treble: null });
  const canvasRef = useRef(null);
  const activeBlobUrlRef = useRef(null);
  const streamAbortRef = useRef(null);
  const sleepTimeoutRef = useRef(null);
  const lyricsContainerRef = useRef(null);
  const eqPanelRef = useRef(null);
  const eqToggleBtnRef = useRef(null);
  const pickerMenuRef = useRef(null);

  // Sync Engine Refs
  const syncWsRef = useRef(null);
  const syncClockRef = useRef(null);
  const syncAudioRef = useRef(null);
  const syncTransportRef = useRef(null);
  const lastAppliedSyncEpochRef = useRef(-1);
  const calProgressTimerRef = useRef(null);
  const syncSongAbortRef = useRef(null);

  // Keep latest state accessible inside audio event listeners
  const stateRef = useRef({});
  stateRef.current = {
    songs,
    playlists,
    playbackQueue,
    shuffledQueue,
    playbackContextName,
    upNextQueue,
    playHistory,
    currentSongId,
    isPlaying,
    playbackMode,
    speed,
    volume,
    muted,
    eqGains,
    joinedSync,
    syncAudioReady,
    syncHasMic,
    myDeviceName,
    syncDevices,
    syncTransport,
  };

  const radiostate = playbackMode === 'radio';
  const currentSong = songs.find((s) => s.id === currentSongId) || null;

  // Authenticated fetch helper with CSRF token support
  const apiFetch = useCallback((path, options = {}) => {
    const method = (options.method || 'GET').toUpperCase();
    const headers = new Headers(options.headers || {});
    if (csrfTokenRef.current && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      headers.set('X-CSRF-Token', csrfTokenRef.current);
    }
    return fetch(path, { ...options, headers, credentials: 'same-origin' });
  }, []);

  // Theme synchronization
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('mp_theme', theme);
  }, [theme]);

  // Disable right-click context menu
  useEffect(() => {
    const blockContext = (e) => e.preventDefault();
    document.addEventListener('contextmenu', blockContext);
    return () => document.removeEventListener('contextmenu', blockContext);
  }, []);

  // Close popovers when clicking outside
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (
        eqOpen &&
        eqPanelRef.current &&
        !eqPanelRef.current.contains(e.target) &&
        eqToggleBtnRef.current &&
        !eqToggleBtnRef.current.contains(e.target)
      ) {
        setEqOpen(false);
      }
      if (pickerState.open && pickerMenuRef.current && !pickerMenuRef.current.contains(e.target)) {
        setPickerState((prev) => ({ ...prev, open: false }));
      }
    };
    document.addEventListener('click', handleClickOutside);
    return () => document.removeEventListener('click', handleClickOutside);
  }, [eqOpen, pickerState.open]);

  // Initialize Audio element once
  useEffect(() => {
    const audio = new Audio();
    audio.crossOrigin = 'anonymous';
    audio.playsInline = true;
    audio.setAttribute('playsinline', '');
    audio.setAttribute('webkit-playsinline', '');
    audio.volume = volume;
    audioRef.current = audio;

    return () => {
      audio.pause();
      if (activeBlobUrlRef.current) URL.revokeObjectURL(activeBlobUrlRef.current);
    };
  }, []);

  // Keep mobile body layout class synced strictly for mobile devices (desktop untouched)
  useEffect(() => {
    const onResize = () => setIsMobileUi(isMobileDevice());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    document.body.classList.toggle('is-mobile-body', isMobileUi);
    return () => document.body.classList.remove('is-mobile-body');
  }, [isMobileUi]);

  // ==================== WEB AUDIO API & VISUALIZER ====================
  const initWebAudio = useCallback(() => {
    if (audioCtxRef.current || !audioRef.current) return;
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioContext();
      const source = ctx.createMediaElementSource(audioRef.current);

      const bass = ctx.createBiquadFilter();
      bass.type = 'lowshelf';
      bass.frequency.value = 200;

      const mid = ctx.createBiquadFilter();
      mid.type = 'peaking';
      mid.frequency.value = 1000;

      const treble = ctx.createBiquadFilter();
      treble.type = 'highshelf';
      treble.frequency.value = 3200;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;

      source.connect(bass);
      bass.connect(mid);
      mid.connect(treble);
      treble.connect(analyser);
      analyser.connect(ctx.destination);

      ctx.onstatechange = () => {
        if (
          (ctx.state === 'suspended' || ctx.state === 'interrupted') &&
          stateRef.current.isPlaying &&
          !stateRef.current.joinedSync
        ) {
          ctx.resume().catch(() => {});
        }
      };

      audioCtxRef.current = ctx;
      analyserRef.current = analyser;
      filtersRef.current = { bass, mid, treble };
    } catch (err) {
      console.warn('Web Audio API unavailable:', err);
    }
  }, []);

  useEffect(() => {
    let animId;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');

    const renderFrame = () => {
      animId = requestAnimationFrame(renderFrame);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const activeAnalyser = stateRef.current.joinedSync
        ? syncAudioRef.current?.analyserNode
        : analyserRef.current;
      if (!stateRef.current.isPlaying || !activeAnalyser) return;

      const analyser = activeAnalyser;
      const bufferLength = analyser.frequencyBinCount;
      const dataArray = new Uint8Array(bufferLength);
      analyser.getByteFrequencyData(dataArray);

      const barWidth = canvas.width / bufferLength - 3;
      let x = 0;
      for (let i = 0; i < bufferLength; i++) {
        const barHeight = Math.max(2, (dataArray[i] / 255) * canvas.height);
        ctx.fillStyle = '#FA243C';
        ctx.beginPath();
        ctx.roundRect(x, canvas.height - barHeight, barWidth, barHeight, 2);
        ctx.fill();
        x += barWidth + 3;
      }
    };
    renderFrame();
    return () => cancelAnimationFrame(animId);
  }, []);

  // ==================== LIBRARY & PLAYLIST LOADING ====================
  const syncPlaylistsWithFavorites = useCallback((loadedSongs, loadedPlaylists) => {
    const favIds = loadedSongs.filter((s) => s.favorite).map((s) => s.id);
    const list = [...loadedPlaylists];
    const existingFav = list.find((p) => String(p.id) === 'favorites');
    if (existingFav) {
      existingFav.song_ids = favIds;
      existingFav.is_system = true;
    } else {
      list.unshift({
        id: 'favorites',
        name: 'Favorites',
        is_system: true,
        song_ids: favIds,
      });
    }
    return list;
  }, []);

  const loadLibraryAndPlaylists = useCallback(async () => {
    try {
      const metaRes = await apiFetch('/songs/metadata');
      let loadedSongs = [];
      let loadedPlaylists = [];

      if (metaRes.ok) {
        loadedSongs = await metaRes.json();
        const plRes = await apiFetch('/playlists');
        loadedPlaylists = plRes.ok ? await plRes.json() : [];
      } else {
        const legacyRes = await apiFetch('/songs');
        const legacyData = await legacyRes.json();
        loadedSongs = Object.entries(legacyData).map(([id, name]) => ({
          id: parseInt(id, 10),
          title: name.includes(' - ') ? name.split(' - ')[1] : name,
          artist: name.includes(' - ') ? name.split(' - ')[0] : 'Unknown Artist',
          album: 'Single',
          duration: 0,
          favorite: false,
        }));
      }

      const syncedPlaylists = syncPlaylistsWithFavorites(loadedSongs, loadedPlaylists);
      setSongs(loadedSongs);
      setPlaylists(syncedPlaylists);

      if (stateRef.current.playbackQueue.length === 0 && loadedSongs.length > 0) {
        const allIds = loadedSongs.map((s) => s.id);
        setPlaybackQueue(allIds);
        setPlaybackContextName('Library');
        setShuffledQueue(buildShuffledQueue(allIds, stateRef.current.currentSongId));
      }
    } catch (err) {
      console.error('Error loading library:', err);
    }
  }, [apiFetch, syncPlaylistsWithFavorites]);

  // Check authentication on mount
  useEffect(() => {
    apiFetch('/auth/me')
      .then((r) => r.json())
      .then((data) => {
        if (data.authenticated) {
          csrfTokenRef.current = data.csrf_token || '';
          setUsername(data.username);
          setAuthenticated(true);
          loadLibraryAndPlaylists();
        }
      })
      .catch(() => setAuthError('Unable to connect to server.'));
  }, [apiFetch, loadLibraryAndPlaylists]);

  // ==================== LYRICS PARSING & SYNC ====================
  const parseLyrics = useCallback((lrcText) => {
    if (!lrcText || !lrcText.trim()) {
      setLyricsLines([{ text: 'No lyrics available for this song.', time: null, synced: false }]);
      setActiveLyricIdx(-1);
      return;
    }
    const rawLines = lrcText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const parsed = [];
    const tsRegex = /\[(\d+):(\d+)(?:[.:](\d+))?\]/g;

    rawLines.forEach((line) => {
      const matches = [...line.matchAll(tsRegex)];
      if (matches.length > 0) {
        const text = line.replace(tsRegex, '').trim();
        if (!text) return;
        for (const m of matches) {
          const mins = parseInt(m[1], 10);
          const secs = parseInt(m[2], 10);
          const fracStr = m[3] || '0';
          const frac = parseInt(fracStr, 10) / Math.pow(10, fracStr.length);
          const time = mins * 60 + secs + frac;
          parsed.push({ time, text, synced: true });
        }
      }
    });

    if (parsed.length > 0) {
      parsed.sort((a, b) => a.time - b.time);
      setLyricsLines(parsed);
      setActiveLyricIdx(-1);
    } else {
      setLyricsLines(
        rawLines
          .filter((l) => l.trim())
          .map((l) => ({ text: l.trim(), time: null, synced: false }))
      );
      setActiveLyricIdx(-1);
    }
  }, []);

  useEffect(() => {
    const synced = lyricsLines.filter((l) => l.synced && l.time !== null);
    if (!synced.length) return;

    let idx = -1;
    for (let i = 0; i < lyricsLines.length; i++) {
      const lyric = lyricsLines[i];
      if (lyric.time !== null && currentTime >= lyric.time) {
        idx = i;
      } else if (lyric.time !== null && currentTime < lyric.time) {
        break;
      }
    }

    if (idx !== activeLyricIdx) {
      setActiveLyricIdx(idx);
      if (idx !== -1) {
        const container = lyricsContainerRef.current;
        if (container) {
          const pNodes = container.getElementsByTagName('p');
          pNodes[idx]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
    }
  }, [currentTime, lyricsLines, activeLyricIdx]);

  // Center active lyric immediately when switching into the Lyrics view
  useEffect(() => {
    if ((activeTab === 'lyrics' || radiostate) && activeLyricIdx >= 0) {
      const container = lyricsContainerRef.current;
      if (container) {
        const pNodes = container.getElementsByTagName('p');
        pNodes[activeLyricIdx]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }, [activeTab, radiostate, activeLyricIdx]);

  // ==================== ACCOUNT MULTI-DEVICE SYNC ENGINE ====================
  const sendSyncWs = useCallback((msg) => {
    const ws = syncWsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }, []);

  const fetchDecryptedSong = useCallback(
    async (songId, signal) => {
      const tokenRes = await apiFetch(`/stream/token/${songId}`, {
        method: 'POST',
        signal,
      });
      if (!tokenRes.ok) throw new Error('Could not authorize audio stream');
      const ticket = await tokenRes.json();

      const streamRes = await apiFetch(`/stream/audio/${encodeURIComponent(ticket.token)}`, {
        method: 'GET',
        headers: { 'X-Stream-Client': 'MusicPlayerWeb' },
        signal,
      });
      if (!streamRes.ok) throw new Error('Audio stream fetch failed');

      const encryptedBuffer = await streamRes.arrayBuffer();
      if (signal?.aborted) return null;

      const bytes = new Uint8Array(encryptedBuffer);
      const keyBytes = hexToUint8Array(ticket.key);
      for (let i = 0; i < bytes.length; i++) {
        bytes[i] ^= keyBytes[i & 31];
      }
      return { bytes, mime: ticket.mime || 'audio/mpeg' };
    },
    [apiFetch]
  );

  const applySyncDeviceParams = useCallback((devicesList) => {
    const engine = syncAudioRef.current;
    if (!engine) return;
    const list = devicesList || stateRef.current.syncDevices || [];
    const myDev = list.find((d) => d.deviceId === myDeviceIdRef.current);
    const anySolo = list.some((d) => d.solo);
    engine.applyParams({
      totalDelayMs: myDev ? myDev.totalDelayMs : 0,
      gain: myDev ? myDev.gain : 1,
      autoGain: myDev ? myDev.autoGain : 1,
      channelMode: myDev ? myDev.channelMode : 'stereo',
      polarity: myDev ? myDev.polarity : 1,
      effectiveMuted: myDev ? myDev.muted || (anySolo && !myDev.solo) : false,
      localVolume: stateRef.current.volume,
      localMuted: stateRef.current.muted,
      eq: stateRef.current.eqGains,
    });
  }, []);

  const applySyncTransport = useCallback(
    async (transport, force = false) => {
      if (!transport) return;
      syncTransportRef.current = transport;
      setSyncTransport(transport);

      if (!stateRef.current.joinedSync) return;
      const engine = syncAudioRef.current;
      if (!engine || !engine.isReady) return;

      applySyncDeviceParams();

      if (!force && transport.epoch === lastAppliedSyncEpochRef.current) {
        return;
      }
      lastAppliedSyncEpochRef.current = transport.epoch;

      // Always stop the previous song immediately while loading/switching tracks
      engine.stopPlayback();
      setIsPlaying(false);

      if (transport.testMode && transport.testMode !== 'none') {
        if (syncSongAbortRef.current) syncSongAbortRef.current.abort();
        setIsLoadingSong(false);
        const dur = await engine.loadTestSignal(transport.testMode);
        if (syncTransportRef.current?.epoch !== transport.epoch) return;
        setDuration(dur);
        setBufferedPct(100);
        if (transport.status === 'playing') {
          engine.schedulePlayback(transport);
          setIsPlaying(true);
        }
        return;
      }

      if (transport.songId !== null && transport.songId !== undefined) {
        const song = stateRef.current.songs.find((s) => s.id === transport.songId);
        if (stateRef.current.currentSongId !== transport.songId) {
          setCurrentSongId(transport.songId);
          setActiveLyricIdx(-1);
          setCurrentTime(transport.positionSec || 0);
          setDuration(song?.duration || 0);
          setBufferedPct(0);
          const nextCoverUrl = `/${transport.songId}/image`;
          setCoverUrl(nextCoverUrl);
          apiFetch(`/${transport.songId}/lyrics`)
            .then((r) => (r.ok ? r.text() : ''))
            .then(parseLyrics)
            .catch(() => parseLyrics(''));

          if (song && 'mediaSession' in navigator) {
            navigator.mediaSession.metadata = new MediaMetadata({
              title: song.title,
              artist: song.artist,
              album: song.album,
              artwork: [{ src: nextCoverUrl, sizes: '512x512', type: 'image/png' }],
            });
          }
        }
      }

      if (transport.status !== 'playing') {
        setIsLoadingSong(false);
        setCurrentTime(transport.positionSec || 0);
        return;
      }

      if (transport.songId === null || transport.songId === undefined) {
        setIsLoadingSong(false);
        return;
      }

      const cacheKey = `song:${transport.songId}`;
      try {
        if (engine.hasCached(cacheKey)) {
          const dur = engine.selectCached(cacheKey);
          setDuration(dur);
          setBufferedPct(100);
          setIsLoadingSong(false);
          sendSyncWs({
            type: 'device:update',
            patch: { loadStatus: 'loaded', loadedSongId: transport.songId },
          });
        } else {
          if (syncSongAbortRef.current) syncSongAbortRef.current.abort();
          const ac = new AbortController();
          syncSongAbortRef.current = ac;
          setIsLoadingSong(true);
          setBufferedPct(20);
          sendSyncWs({
            type: 'device:update',
            patch: { loadStatus: 'loading', loadedSongId: null },
          });
          const result = await fetchDecryptedSong(transport.songId, ac.signal);
          if (!result || ac.signal.aborted) return;
          setBufferedPct(75);
          const dur = await engine.loadDecodedArrayBuffer(cacheKey, result.bytes.buffer);
          if (ac.signal.aborted) return;
          setDuration(dur);
          setBufferedPct(100);
          setIsLoadingSong(false);
          sendSyncWs({
            type: 'device:update',
            patch: { loadStatus: 'loaded', loadedSongId: transport.songId },
          });
        }

        // Re-check that transport hasn't moved on while decoding
        const latest = syncTransportRef.current;
        if (
          latest &&
          latest.status === 'playing' &&
          latest.songId === transport.songId &&
          stateRef.current.joinedSync
        ) {
          if (latest.speed && latest.speed !== stateRef.current.speed) {
            setSpeed(latest.speed);
          }
          engine.schedulePlayback(latest);
          setIsPlaying(true);
        }
      } catch (err) {
        if (err.name !== 'AbortError') {
          console.error('Synced playback failed:', err);
          setIsLoadingSong(false);
          sendSyncWs({
            type: 'device:update',
            patch: { loadStatus: 'error' },
          });
        }
      }
    },
    [apiFetch, applySyncDeviceParams, fetchDecryptedSong, parseLyrics, sendSyncWs]
  );

  // Sync progress bar & lyrics timer while joinedSync is active
  useEffect(() => {
    if (!joinedSync) return;
    const timer = setInterval(() => {
      const engine = syncAudioRef.current;
      const t = syncTransportRef.current;
      if (!engine || !t) return;
      if (t.status === 'playing' && engine.activeSource) {
        setCurrentTime(engine.getEstimatedPositionSec(t));
        const dur = engine.getDurationSec();
        if (dur > 0) setDuration(dur);
      }
    }, 90);
    return () => clearInterval(timer);
  }, [joinedSync]);

  // Connect WebSocket to account-scoped /ws/sync whenever authenticated
  useEffect(() => {
    if (!authenticated) {
      if (syncWsRef.current) {
        try {
          syncWsRef.current.close();
        } catch {
          // ignore
        }
        syncWsRef.current = null;
      }
      if (syncClockRef.current) syncClockRef.current.stop();
      if (syncAudioRef.current) syncAudioRef.current.stopPlayback();
      if (calProgressTimerRef.current) {
        clearInterval(calProgressTimerRef.current);
        calProgressTimerRef.current = null;
      }
      setSyncWsConnected(false);
      setSyncReplacedByTab(false);
      setJoinedSync(false);
      setSyncDevices([]);
      setCalProgress(null);
      setCalMicLevel(null);
      return;
    }

    let closedByEffect = false;
    let reconnectTimer = null;
    setSyncReplacedByTab(false);

    if (!syncClockRef.current) {
      syncClockRef.current = new SyncClock(
        (pingMsg) => sendSyncWs(pingMsg),
        ({ clockOffsetMs, rttMs, locked }) => {
          setSyncClockInfo({ clockOffsetMs, rttMs, locked });
          sendSyncWs({ type: 'clock:report', clockOffsetMs, rttMs });
        }
      );
    }
    if (!syncAudioRef.current) {
      syncAudioRef.current = new SyncAudioEngine(syncClockRef.current);
    }

    const connect = () => {
      if (closedByEffect) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws/sync`);
      syncWsRef.current = ws;

      ws.onopen = () => {
        if (syncWsRef.current !== ws) {
          try { ws.close(); } catch {}
          return;
        }
        setSyncWsConnected(true);
        setSyncReplacedByTab(false);
        const curSongId = syncTransportRef.current?.songId ?? stateRef.current.currentSongId;
        const alreadyCached =
          curSongId !== null &&
          curSongId !== undefined &&
          Boolean(syncAudioRef.current?.hasCached(`song:${curSongId}`));
        ws.send(
          JSON.stringify({
            type: 'hello',
            deviceId: myDeviceIdRef.current,
            name: stateRef.current.myDeviceName,
            platform: platformInfoRef.current.platform,
            browser: platformInfoRef.current.browser,
            joinedSync: stateRef.current.joinedSync,
            audioReady: Boolean(syncAudioRef.current?.isReady),
            hasMic: stateRef.current.syncHasMic,
            loadStatus: alreadyCached ? 'loaded' : 'idle',
            loadedSongId: alreadyCached ? curSongId : null,
          })
        );
        syncClockRef.current.reset();
        syncClockRef.current.start();
      };

      ws.onclose = (event) => {
        if (syncWsRef.current !== ws) return;
        setSyncWsConnected(false);
        syncClockRef.current?.stop();

        // Another tab in this same browser took over this deviceId — do NOT ping-pong reconnect!
        if (event && event.code === 4001) {
          setSyncReplacedByTab(true);
          setJoinedSync(false);
          stateRef.current.joinedSync = false;
          syncAudioRef.current?.stopPlayback();
          setIsPlaying(false);
          setIsLoadingSong(false);
          return;
        }

        if (!closedByEffect) {
          reconnectTimer = setTimeout(connect, 2000);
        }
      };

      ws.onmessage = async (event) => {
        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }

        if (msg.type === 'pong') {
          syncClockRef.current?.handlePong(msg);
          return;
        }

        if (msg.type === 'state') {
          setSyncDevices(msg.devices || []);
          applySyncDeviceParams(msg.devices || []);
          if (msg.transport) {
            await applySyncTransport(msg.transport, false);
          }
          return;
        }

        if (msg.type === 'sync:transport') {
          await applySyncTransport(msg.transport, true);
          return;
        }

        if (msg.type === 'device:identify_tone') {
          syncAudioRef.current?.playIdentifyTone(msg.startServerTimeMs);
          return;
        }

        if (msg.type === 'cal:prepare_mic') {
          try {
            await syncAudioRef.current.unlock();
            setSyncAudioReady(true);
            setSyncHasMic(true);
            await syncAudioRef.current.startCalibrationRecording((rms) => {
              setCalMicLevel(rms);
            });
            sendSyncWs({ type: 'cal:mic_ready', calibrationId: msg.calibrationId });
          } catch (err) {
            sendSyncWs({
              type: 'cal:mic_error',
              calibrationId: msg.calibrationId,
              error: err.message || 'Microphone access denied.',
            });
          }
          return;
        }

        if (msg.type === 'cal:play_slots') {
          try {
            if (!syncAudioRef.current.isReady) {
              await syncAudioRef.current.unlock();
              setSyncAudioReady(true);
            }
            syncAudioRef.current.scheduleCalibrationChirps(msg.slots || []);
          } catch {
            // ignore unlock failure
          }
          return;
        }

        if (msg.type === 'cal:scheduled') {
          const slots = msg.slots || [];
          if (!slots.length) return;
          const firstStart = slots[0].scheduledServerTimeMs - 400;
          const totalEnd = slots[slots.length - 1].scheduledServerTimeMs + 950;
          if (calProgressTimerRef.current) clearInterval(calProgressTimerRef.current);
          calProgressTimerRef.current = setInterval(() => {
            const now = syncClockRef.current.nowServerMs();
            const pct = Math.max(
              5,
              Math.min(92, Math.round(((now - firstStart) / (totalEnd - firstStart)) * 90))
            );
            const activeSlot =
              slots.find(
                (s) => now >= s.scheduledServerTimeMs - 200 && now <= s.scheduledServerTimeMs + 950
              ) || slots[slots.length - 1];
            const dev = (stateRef.current.syncDevices || []).find(
              (d) => d.deviceId === activeSlot.deviceId
            );
            setCalProgress({
              title: `Measuring "${dev ? dev.name : activeSlot.deviceId}" (Pass ${
                activeSlot.passIndex + 1
              })`,
              pct,
            });
          }, 80);
          return;
        }

        if (msg.type === 'cal:finish_mic') {
          setCalProgress({ title: 'Analyzing acoustic peaks…', pct: 95 });
          setCalMicLevel(null);
          setTimeout(() => {
            const measurements = syncAudioRef.current.analyzeCalibrationRecording(msg.slots || []);
            sendSyncWs({
              type: 'cal:mic_results',
              calibrationId: msg.calibrationId,
              measurements,
            });
          }, 30);
          return;
        }

        if (msg.type === 'cal:complete') {
          if (calProgressTimerRef.current) {
            clearInterval(calProgressTimerRef.current);
            calProgressTimerRef.current = null;
          }
          setCalProgress(null);
          setCalMicLevel(null);
          setCalResult(msg.solution);
          return;
        }

        if (msg.type === 'cal:aborted' || msg.type === 'cal:error') {
          if (calProgressTimerRef.current) {
            clearInterval(calProgressTimerRef.current);
            calProgressTimerRef.current = null;
          }
          setCalProgress(null);
          setCalMicLevel(null);
          syncAudioRef.current?.stopCalibrationRecording();
          alert(msg.reason || msg.error || 'Calibration stopped.');
        }
      };
    };

    connect();

    return () => {
      closedByEffect = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (calProgressTimerRef.current) {
        clearInterval(calProgressTimerRef.current);
        calProgressTimerRef.current = null;
      }
      if (syncWsRef.current) {
        try {
          syncWsRef.current.close();
        } catch {
          // ignore
        }
        syncWsRef.current = null;
      }
      syncClockRef.current?.stop();
    };
  }, [authenticated, syncReconnectNonce, applySyncDeviceParams, applySyncTransport, sendSyncWs]);

  // ==================== PLAYBACK ENGINE ====================
  const setPlaybackContext = useCallback((songIds, contextName, anchorSongId = stateRef.current.currentSongId) => {
    const validIds = songIds.filter((id) => stateRef.current.songs.some((s) => s.id === id));
    if (!validIds.length) return;
    setPlaybackQueue(validIds);
    setPlaybackContextName(contextName || 'Library');
    setShuffledQueue(buildShuffledQueue(validIds, anchorSongId));
  }, []);

  const playSong = useCallback(
    async (songId, options = {}) => {
      const song = stateRef.current.songs.find((s) => s.id === songId);
      if (!song || !audioRef.current) return;

      if (
        options.recordHistory &&
        stateRef.current.currentSongId !== null &&
        stateRef.current.currentSongId !== songId
      ) {
        setPlayHistory((prev) => [...prev.slice(-99), stateRef.current.currentSongId]);
      }

      // If this device is joined to the account's Sync Speaker Group, broadcast synchronized play
      if (stateRef.current.joinedSync && !options.fromRemoteSync) {
        syncAudioRef.current?.stopPlayback();
        setIsPlaying(false);
        setIsLoadingSong(!syncAudioRef.current?.hasCached(`song:${songId}`));
        setCurrentTime(typeof options.seekTime === 'number' ? options.seekTime : 0);
        setDuration(song.duration || 0);
        setBufferedPct(0);

        if (syncAudioRef.current && !syncAudioRef.current.isReady) {
          await syncAudioRef.current.unlock().catch(() => {});
          setSyncAudioReady(Boolean(syncAudioRef.current.isReady));
          sendSyncWs({
            type: 'device:update',
            patch: { audioReady: Boolean(syncAudioRef.current.isReady) },
          });
        }
        sendSyncWs({
          type: 'sync:transport',
          action: 'play',
          songId,
          positionSec: typeof options.seekTime === 'number' ? options.seekTime : 0,
          speed: stateRef.current.speed || 1,
          playbackMode: stateRef.current.playbackMode,
          ...(Number.isInteger(options.expectedEpoch) ? { expectedEpoch: options.expectedEpoch } : {}),
        });
        return;
      }

      // On iOS/iPadOS Solo mode, keep native <audio> unattached from Web Audio unless EQ is used
      // so screen auto-lock and background playback never get suspended by iOS Safari.
      if (!isIOSRef.current) {
        initWebAudio();
      }
      if (
        audioCtxRef.current &&
        (audioCtxRef.current.state === 'suspended' || audioCtxRef.current.state === 'interrupted')
      ) {
        audioCtxRef.current.resume().catch(() => {});
      }

      if (streamAbortRef.current) {
        streamAbortRef.current.abort();
      }
      const abortController = new AbortController();
      streamAbortRef.current = abortController;

      // Stop the previous song immediately while fetching/decrypting the new audio
      const prevAudio = audioRef.current;
      prevAudio.pause();
      prevAudio.currentTime = 0;
      setIsPlaying(false);
      setIsLoadingSong(true);
      setCurrentTime(typeof options.seekTime === 'number' ? options.seekTime : 0);
      setDuration(song.duration || 0);
      setBufferedPct(0);

      setCurrentSongId(songId);
      setActiveLyricIdx(-1);

      const nextCoverUrl = `/${songId}/image`;
      setCoverUrl(nextCoverUrl);

      apiFetch(`/${songId}/lyrics`)
        .then((r) => (r.ok ? r.text() : ''))
        .then(parseLyrics)
        .catch(() => parseLyrics(''));

      try {
        const decrypted = await fetchDecryptedSong(songId, abortController.signal);
        if (!decrypted || abortController.signal.aborted) return;

        const blob = new Blob([decrypted.bytes], { type: decrypted.mime });
        if (activeBlobUrlRef.current) {
          URL.revokeObjectURL(activeBlobUrlRef.current);
        }
        const blobUrl = URL.createObjectURL(blob);
        activeBlobUrlRef.current = blobUrl;

        const audio = audioRef.current;
        audio.src = blobUrl;
        audio.playbackRate = stateRef.current.speed || 1;
        if (typeof options.seekTime === 'number') {
          audio.currentTime = options.seekTime;
        }
        await audio.play().catch(() => {});
        setIsLoadingSong(false);
        setIsPlaying(true);

        if ('mediaSession' in navigator) {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: song.title,
            artist: song.artist,
            album: song.album,
            artwork: [{ src: nextCoverUrl, sizes: '512x512', type: 'image/png' }],
          });
        }
      } catch (err) {
        if (err.name !== 'AbortError') {
          console.error('Secure playback failed:', err);
          setIsLoadingSong(false);
        }
      }
    },
    [apiFetch, fetchDecryptedSong, initWebAudio, parseLyrics, sendSyncWs]
  );

  const startRadio = useCallback(() => {
    apiFetch('/radio')
      .then((r) => r.json())
      .then((data) => {
        const [mins, secs] = String(data[1] || '00:00')
          .split(':')
          .map(Number);
        playSong(data[0], { recordHistory: false, seekTime: (mins || 0) * 60 + (secs || 0) });
      })
      .catch((err) => console.error('Radio error:', err));
  }, [apiFetch, playSong]);

  const changeRadioSong = useCallback(
    async (direction) => {
      if (stateRef.current.playbackMode !== 'radio') return;
      try {
        const res = await apiFetch(`/radio/${direction}`, { method: 'POST' });
        if (!res.ok) return;
        const data = await res.json();
        await playSong(data.song_id, { recordHistory: false, seekTime: 0 });
      } catch (err) {
        console.error('Radio switch failed:', err);
      }
    },
    [apiFetch, playSong]
  );

  const getActiveOrderedQueue = useCallback(() => {
    const { playbackQueue: pq, shuffledQueue: sq, playbackMode: mode, songs: allSongs, currentSongId: cid } =
      stateRef.current;
    let baseQueue = pq;
    if (!baseQueue.length && allSongs.length) {
      baseQueue = allSongs.map((s) => s.id);
    }
    if (mode === 'random') {
      if (sq.length !== baseQueue.length) {
        const rebuilt = buildShuffledQueue(baseQueue, cid);
        setShuffledQueue(rebuilt);
        return rebuilt;
      }
      return sq;
    }
    return baseQueue;
  }, []);

  const nextSong = useCallback(() => {
    if (stateRef.current.playbackMode === 'radio') {
      changeRadioSong('next');
      return;
    }
    if (stateRef.current.upNextQueue.length > 0) {
      const [nextQueuedId, ...rest] = stateRef.current.upNextQueue;
      setUpNextQueue(rest);
      playSong(nextQueuedId, { recordHistory: true });
      return;
    }

    const activeOrder = getActiveOrderedQueue();
    if (!activeOrder.length) return;

    const cid = stateRef.current.currentSongId;
    const curIdx = activeOrder.indexOf(cid);
    if (curIdx === -1) {
      playSong(activeOrder[0], { recordHistory: true });
      return;
    }

    if (
      stateRef.current.playbackMode === 'random' &&
      curIdx === activeOrder.length - 1 &&
      activeOrder.length > 1
    ) {
      const reshuffled = buildShuffledQueue(stateRef.current.playbackQueue, null);
      if (reshuffled[0] === cid) {
        const swapIdx = Math.floor(Math.random() * (reshuffled.length - 1)) + 1;
        [reshuffled[0], reshuffled[swapIdx]] = [reshuffled[swapIdx], reshuffled[0]];
      }
      setShuffledQueue(reshuffled);
      playSong(reshuffled[0], { recordHistory: true });
      return;
    }

    const nextIdx = (curIdx + 1) % activeOrder.length;
    playSong(activeOrder[nextIdx], { recordHistory: true });
  }, [changeRadioSong, getActiveOrderedQueue, playSong]);

  const previousSong = useCallback(() => {
    if (stateRef.current.playbackMode === 'radio') {
      changeRadioSong('previous');
      return;
    }
    if (stateRef.current.joinedSync) {
      const pos = syncAudioRef.current?.getEstimatedPositionSec(syncTransportRef.current) || 0;
      if (pos > 3) {
        sendSyncWs({ type: 'sync:transport', action: 'seek', positionSec: 0 });
        return;
      }
    } else if (audioRef.current && audioRef.current.currentTime > 3) {
      audioRef.current.currentTime = 0;
      return;
    }
    const history = [...stateRef.current.playHistory];
    while (history.length > 0) {
      const prevId = history.pop();
      if (stateRef.current.songs.some((s) => s.id === prevId)) {
        setPlayHistory(history);
        playSong(prevId, { recordHistory: false });
        return;
      }
    }
    const activeOrder = getActiveOrderedQueue();
    if (!activeOrder.length) return;
    const curIdx = activeOrder.indexOf(stateRef.current.currentSongId);
    const prevIdx = curIdx > 0 ? curIdx - 1 : activeOrder.length - 1;
    playSong(activeOrder[prevIdx], { recordHistory: false });
  }, [changeRadioSong, getActiveOrderedQueue, playSong, sendSyncWs]);

  // Auto-advance queue when a synced song finishes naturally
  useEffect(() => {
    const engine = syncAudioRef.current;
    if (!engine) return;
    engine.onTrackEnded = (endedEpoch) => {
      if (!stateRef.current.joinedSync) return;
      const t = syncTransportRef.current;
      if (!t || t.epoch !== endedEpoch) return;
      if (t.leaderDeviceId && t.leaderDeviceId !== myDeviceIdRef.current) return;

      if (stateRef.current.upNextQueue.length > 0) {
        const [nextId, ...rest] = stateRef.current.upNextQueue;
        setUpNextQueue(rest);
        playSong(nextId, { recordHistory: true, expectedEpoch: endedEpoch });
        return;
      }
      const mode = stateRef.current.playbackMode;
      if (mode === 'once') {
        sendSyncWs({ type: 'sync:transport', action: 'stop', expectedEpoch: endedEpoch });
      } else if (mode === 'radio') {
        startRadio();
      } else {
        const activeOrder = getActiveOrderedQueue();
        if (!activeOrder.length) return;
        const curIdx = activeOrder.indexOf(stateRef.current.currentSongId);
        const nextIdx = curIdx === -1 ? 0 : (curIdx + 1) % activeOrder.length;
        playSong(activeOrder[nextIdx], { recordHistory: true, expectedEpoch: endedEpoch });
      }
    };
  }, [getActiveOrderedQueue, playSong, sendSyncWs, startRadio]);

  // Attach audio element listeners
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const onTimeUpdate = () => {
      setCurrentTime(audio.currentTime || 0);
      setDuration(audio.duration || 0);
    };

    const onProgress = () => {
      if (audio.duration > 0 && audio.buffered.length > 0) {
        const end = audio.buffered.end(audio.buffered.length - 1);
        setBufferedPct((end / audio.duration) * 100);
      }
    };

    const onEnded = () => {
      if (stateRef.current.upNextQueue.length > 0) {
        const [nextId, ...rest] = stateRef.current.upNextQueue;
        setUpNextQueue(rest);
        playSong(nextId, { recordHistory: true });
        return;
      }
      const mode = stateRef.current.playbackMode;
      if (mode === 'loop') {
        playSong(stateRef.current.currentSongId, { recordHistory: false });
      } else if (mode === 'random' || mode === 'queue') {
        nextSong();
      } else if (mode === 'once') {
        setIsPlaying(false);
      } else if (mode === 'radio') {
        startRadio();
      }
    };

    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('progress', onProgress);
    audio.addEventListener('ended', onEnded);
    return () => {
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('progress', onProgress);
      audio.removeEventListener('ended', onEnded);
    };
  }, [nextSong, playSong, startRadio]);

  // Browsed songs helper
  const getBrowsedSongs = useCallback(() => {
    let baseList = [];
    if (activeTab === 'all' || activeTab === 'lyrics') {
      baseList = songs;
    } else if (activeTab === 'playlists') {
      const pl = playlists.find((p) => String(p.id) === String(selectedPlaylistId));
      if (pl) {
        baseList = pl.song_ids.map((id) => songs.find((s) => s.id === id)).filter(Boolean);
      }
    }
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      baseList = baseList.filter(
        (s) =>
          s.title.toLowerCase().includes(q) ||
          s.artist.toLowerCase().includes(q) ||
          s.album.toLowerCase().includes(q)
      );
    }
    return baseList;
  }, [activeTab, playlists, searchQuery, selectedPlaylistId, songs]);

  const getCurrentBrowseContextLabel = useCallback(() => {
    let label = 'Library';
    if (activeTab === 'playlists') {
      const pl = playlists.find((p) => String(p.id) === String(selectedPlaylistId));
      label = pl ? pl.name : 'Playlist';
    }
    if (searchQuery.trim()) {
      label += ` ("${searchQuery.trim()}")`;
    }
    return label;
  }, [activeTab, playlists, searchQuery, selectedPlaylistId]);

  const togglePlayPause = useCallback(async () => {
    if (stateRef.current.joinedSync) {
      const engine = syncAudioRef.current;
      if (engine && !engine.isReady) {
        await engine.unlock().catch(() => {});
        setSyncAudioReady(Boolean(engine.isReady));
        sendSyncWs({ type: 'device:update', patch: { audioReady: Boolean(engine.isReady) } });
      }
      const t = syncTransportRef.current;
      if (t && t.status === 'playing') {
        sendSyncWs({ type: 'sync:transport', action: 'pause' });
        return;
      }
      if (t && (t.songId !== null || (t.testMode && t.testMode !== 'none'))) {
        sendSyncWs({ type: 'sync:transport', action: 'resume' });
        return;
      }
      if (stateRef.current.currentSongId !== null) {
        playSong(stateRef.current.currentSongId, { recordHistory: false });
        return;
      }
      const browsed = getBrowsedSongs();
      const initialList = browsed.length ? browsed : stateRef.current.songs;
      if (initialList.length > 0) {
        const ids = initialList.map((s) => s.id);
        const shuffled = buildShuffledQueue(ids, initialList[0].id);
        setPlaybackQueue(ids);
        setPlaybackContextName(getCurrentBrowseContextLabel());
        setShuffledQueue(shuffled);
        const firstId = stateRef.current.playbackMode === 'random' ? shuffled[0] : initialList[0].id;
        playSong(firstId, { recordHistory: false });
      }
      return;
    }

    if (stateRef.current.currentSongId === null) {
      const browsed = getBrowsedSongs();
      const initialList = browsed.length ? browsed : stateRef.current.songs;
      if (initialList.length > 0) {
        const ids = initialList.map((s) => s.id);
        const shuffled = buildShuffledQueue(ids, initialList[0].id);
        setPlaybackQueue(ids);
        setPlaybackContextName(getCurrentBrowseContextLabel());
        setShuffledQueue(shuffled);
        const firstId = stateRef.current.playbackMode === 'random' ? shuffled[0] : initialList[0].id;
        playSong(firstId, { recordHistory: false });
      }
      return;
    }

    const audio = audioRef.current;
    if (!audio) return;

    if (stateRef.current.isPlaying) {
      audio.pause();
      setIsPlaying(false);
    } else {
      if (stateRef.current.playbackMode === 'radio') {
        startRadio();
      } else {
        audio.play();
      }
      setIsPlaying(true);
    }
  }, [getBrowsedSongs, getCurrentBrowseContextLabel, playSong, sendSyncWs, startRadio]);

  // MediaSession action handlers
  useEffect(() => {
    if ('mediaSession' in navigator) {
      navigator.mediaSession.setActionHandler('play', togglePlayPause);
      navigator.mediaSession.setActionHandler('pause', togglePlayPause);
      navigator.mediaSession.setActionHandler('previoustrack', previousSong);
      navigator.mediaSession.setActionHandler('nexttrack', nextSong);
    }
  }, [togglePlayPause, previousSong, nextSong]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlayPause();
      } else if (e.code === 'ArrowRight') {
        if (stateRef.current.playbackMode !== 'radio') {
          if (stateRef.current.joinedSync && syncAudioRef.current) {
            const dur = syncAudioRef.current.getDurationSec();
            const pos = syncAudioRef.current.getEstimatedPositionSec(syncTransportRef.current);
            if (dur > 0) {
              sendSyncWs({
                type: 'sync:transport',
                action: 'seek',
                positionSec: Math.min(dur, pos + 5),
              });
            }
          } else if (audioRef.current?.duration) {
            audioRef.current.currentTime = Math.min(
              audioRef.current.duration,
              audioRef.current.currentTime + 5
            );
          }
        }
      } else if (e.code === 'ArrowLeft') {
        if (stateRef.current.playbackMode !== 'radio') {
          if (stateRef.current.joinedSync && syncAudioRef.current) {
            const pos = syncAudioRef.current.getEstimatedPositionSec(syncTransportRef.current);
            sendSyncWs({
              type: 'sync:transport',
              action: 'seek',
              positionSec: Math.max(0, pos - 5),
            });
          } else if (audioRef.current?.duration) {
            audioRef.current.currentTime = Math.max(0, audioRef.current.currentTime - 5);
          }
        }
      } else if (e.key.toLowerCase() === 'm') {
        setMuted((prev) => {
          const next = !prev;
          if (audioRef.current) audioRef.current.muted = next;
          syncAudioRef.current?.applyParams({ localMuted: next });
          return next;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sendSyncWs, togglePlayPause]);

  // ==================== FAVORITES & PLAYLIST MUTATIONS ====================
  const toggleFavoriteSong = async (songId) => {
    try {
      const res = await apiFetch(`/favorites/${songId}`, { method: 'POST' });
      if (!res.ok) return;
      const data = await res.json();
      setSongs((prevSongs) => {
        const updated = prevSongs.map((s) => (s.id === songId ? { ...s, favorite: data.favorite } : s));
        setPlaylists((prevPlaylists) => syncPlaylistsWithFavorites(updated, prevPlaylists));
        return updated;
      });
    } catch (err) {
      console.error('Favorite error:', err);
    }
  };

  const toggleSongInPlaylist = async (playlistId, songId, forceRemove = false) => {
    if (String(playlistId) === 'favorites') {
      await toggleFavoriteSong(songId);
      return;
    }
    try {
      const pl = playlists.find((p) => String(p.id) === String(playlistId));
      if (!pl) return;
      const isPresent = pl.song_ids.includes(songId);
      const shouldRemove = forceRemove || isPresent;

      const res = await apiFetch(`/playlists/${playlistId}/songs`, {
        method: shouldRemove ? 'DELETE' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ song_id: songId }),
      });
      if (!res.ok) return;

      setPlaylists((prev) =>
        prev.map((p) => {
          if (String(p.id) !== String(playlistId)) return p;
          const nextIds = shouldRemove
            ? p.song_ids.filter((id) => id !== songId)
            : p.song_ids.includes(songId)
            ? p.song_ids
            : [...p.song_ids, songId];
          return { ...p, song_ids: nextIds };
        })
      );
    } catch (err) {
      console.error('Playlist update error:', err);
    }
  };

  const handleOpenPicker = (songId, e) => {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const menuWidth = 200;
    const left = Math.min(window.innerWidth - menuWidth - 12, Math.max(12, rect.right - menuWidth));
    const top = Math.min(window.innerHeight - 240, rect.bottom + 6);
    setPickerState({ open: true, songId, left, top });
  };

  // ==================== AUTH HANDLERS ====================
  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    setAuthError('');
    const endpoint = authMode === 'login' ? '/auth/login' : '/auth/signup';
    try {
      const res = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(authForm),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Authentication failed');
      csrfTokenRef.current = data.csrf_token || '';
      setUsername(data.username);
      setAuthenticated(true);
      loadLibraryAndPlaylists();
    } catch (err) {
      setAuthError(err.message);
    }
  };

  const handleLogout = async () => {
    if (streamAbortRef.current) streamAbortRef.current.abort();
    if (syncSongAbortRef.current) syncSongAbortRef.current.abort();
    syncAudioRef.current?.stopPlayback();
    syncAudioRef.current?.stopCalibrationRecording();
    await apiFetch('/auth/logout', { method: 'POST' });
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
    }
    if (activeBlobUrlRef.current) {
      URL.revokeObjectURL(activeBlobUrlRef.current);
      activeBlobUrlRef.current = null;
    }
    csrfTokenRef.current = '';
    setAuthenticated(false);
    setJoinedSync(false);
    setIsPlaying(false);
    setAuthForm((prev) => ({
      username: '',
      password: '',
      invite_code: '',
      remember_me: prev.remember_me,
    }));
  };

  // ==================== SYNC UI HANDLERS ====================
  const handleToggleJoinSync = async () => {
    if (!joinedSync) {
      try {
        if (audioRef.current) audioRef.current.pause();
        const ready = await syncAudioRef.current.unlock();
        setSyncAudioReady(ready);
        setJoinedSync(true);
        stateRef.current.joinedSync = true;
        sendSyncWs({
          type: 'device:update',
          patch: { joinedSync: true, audioReady: ready },
        });

        const t = syncTransportRef.current;
        if (t && t.status === 'playing') {
          lastAppliedSyncEpochRef.current = -1;
          await applySyncTransport(t, true);
        } else if (stateRef.current.currentSongId !== null && stateRef.current.isPlaying) {
          // Promote currently playing solo song into the account's synchronized session
          const pos = audioRef.current?.currentTime || 0;
          sendSyncWs({
            type: 'sync:transport',
            action: 'play',
            songId: stateRef.current.currentSongId,
            positionSec: pos,
            speed: stateRef.current.speed || 1,
            playbackMode: stateRef.current.playbackMode,
          });
        }
      } catch (err) {
        alert('Could not unlock speaker audio: ' + err.message);
      }
    } else {
      syncAudioRef.current?.stopPlayback();
      setJoinedSync(false);
      stateRef.current.joinedSync = false;
      setIsPlaying(false);
      setIsLoadingSong(false);
      sendSyncWs({ type: 'device:update', patch: { joinedSync: false, loadStatus: 'idle' } });
    }
  };

  const handleEnableSyncMic = async () => {
    try {
      await syncAudioRef.current.unlock();
      setSyncAudioReady(true);
      await syncAudioRef.current.testMicrophonePermission();
      setSyncHasMic(true);
      sendSyncWs({ type: 'device:update', patch: { audioReady: true, hasMic: true } });
    } catch (err) {
      alert(err.message || 'Microphone permission failed. Open via HTTPS on LAN devices.');
    }
  };

  const handleRenameSyncDevice = () => {
    const next = prompt('Device name for Speaker Sync:', myDeviceName);
    if (next && next.trim()) {
      const clean = next.trim().slice(0, 48);
      setMyDeviceName(clean);
      localStorage.setItem('mp_sync_device_name', clean);
      sendSyncWs({ type: 'device:update', patch: { name: clean } });
    }
  };

  const handleOpenQrModal = async () => {
    setQrModalOpen(true);
    try {
      const res = await apiFetch('/sync/info');
      if (res.ok) {
        setQrInfo(await res.json());
      }
    } catch {
      // ignore
    }
  };

  const handleUpdateSyncDevice = (targetDeviceId, patch) => {
    sendSyncWs({ type: 'device:update', targetDeviceId, patch });
  };

  const handleIdentifySyncDevice = (targetDeviceId) => {
    sendSyncWs({ type: 'device:identify', targetDeviceId });
  };

  const handleToggleSyncTestMode = async (mode) => {
    if (!joinedSync && mode !== 'none') {
      await handleToggleJoinSync();
    }
    sendSyncWs({ type: 'sync:transport', action: 'setTestMode', testMode: mode });
  };

  const handleResetAllSyncCal = () => {
    sendSyncWs({ type: 'sync:transport', action: 'resetAllCalibration' });
  };

  const handleStartAutoCal = async ({ micDeviceId, speakerIds, passes, levelMatch }) => {
    if (!micDeviceId) {
      alert('Select a listening microphone device first.');
      return;
    }
    if (!speakerIds.length) {
      alert('Select at least one speaker to calibrate.');
      return;
    }
    try {
      if (syncAudioRef.current && !syncAudioRef.current.isReady) {
        await syncAudioRef.current.unlock();
        setSyncAudioReady(true);
        sendSyncWs({ type: 'device:update', patch: { audioReady: true } });
      }
    } catch {
      // ignore
    }
    setCalProgress({ title: 'Waiting for microphone device…', pct: 5 });
    sendSyncWs({ type: 'cal:start', micDeviceId, speakerIds, passes, levelMatch });
  };

  const handleCancelAutoCal = () => {
    sendSyncWs({ type: 'cal:cancel' });
  };

  // ==================== RENDER HELPERS ====================
  const getUpcomingContextSongIds = () => {
    const activeOrder = playbackMode === 'random' ? shuffledQueue : playbackQueue;
    if (!activeOrder.length) return [];
    const curIdx = activeOrder.indexOf(currentSongId);
    if (curIdx === -1) return activeOrder.slice();
    return activeOrder.slice(curIdx + 1).concat(activeOrder.slice(0, curIdx));
  };

  const renderSongRow = (song, idx, options = {}) => {
    const isCurrent = song.id === currentSongId && !options.isPriorityQueue;
    return (
      <li
        key={`${options.keyPrefix || 'row'}-${song.id}-${idx}`}
        className={`song-item ${isCurrent ? 'playing' : ''}`}
        onClick={() => {
          if (options.onSelect) {
            options.onSelect(song.id);
          } else {
            const browsedIds = getBrowsedSongs().map((s) => s.id);
            setPlaybackContext(browsedIds, getCurrentBrowseContextLabel(), song.id);
            playSong(song.id, { recordHistory: true });
          }
        }}
      >
        <span className="song-num">{isCurrent && isPlaying ? '♫' : idx + 1}</span>
        <div className="song-info">
          <span className="song-title">{song.title}</span>
          <span className="song-sub">
            {song.artist} — {song.album}
          </span>
        </div>
        <div className="song-actions">
          {!options.isUpNextView ? (
            <button
              className="row-action"
              title="Play Next in Queue"
              onClick={(e) => {
                e.stopPropagation();
                setUpNextQueue((prev) => [...prev, song.id]);
                setQueuedFeedbackId(song.id);
                setTimeout(() => setQueuedFeedbackId(null), 800);
              }}
            >
              {queuedFeedbackId === song.id ? '✓ Queued' : '+Next'}
            </button>
          ) : (
            options.onRemoveQueue && (
              <button
                className="row-action"
                title="Remove from Queue"
                onClick={(e) => {
                  e.stopPropagation();
                  options.onRemoveQueue();
                }}
              >
                ✕
              </button>
            )
          )}

          <button
            className="row-action"
            title="Add or Remove from Playlists"
            onClick={(e) => handleOpenPicker(song.id, e)}
          >
            +List
          </button>

          {activeTab === 'playlists' && !options.isUpNextView && (
            <button
              className="row-action"
              title="Remove from this Playlist"
              onClick={(e) => {
                e.stopPropagation();
                toggleSongInPlaylist(selectedPlaylistId, song.id, true);
              }}
            >
              ✕
            </button>
          )}

          <button
            className={`row-action ${song.favorite ? 'fav-active' : ''}`}
            title="Toggle in Favorites Playlist"
            onClick={(e) => {
              e.stopPropagation();
              toggleFavoriteSong(song.id);
            }}
          >
            ♥
          </button>

          {song.duration > 0 && <span className="song-duration">{formatTime(song.duration)}</span>}
        </div>
      </li>
    );
  };

  const showLyricsView = (radiostate && activeTab !== 'sync') || activeTab === 'lyrics';
  const showSyncView = activeTab === 'sync';
  const syncedDeviceCount = syncDevices.filter((d) => d.joinedSync).length;
  const browsedSongs = getBrowsedSongs();
  const prioritySongs = upNextQueue.map((id) => songs.find((s) => s.id === id)).filter(Boolean);
  const contextSongs = getUpcomingContextSongIds()
    .map((id) => songs.find((s) => s.id === id))
    .filter(Boolean);
  const currentPlObj = playlists.find((p) => String(p.id) === String(selectedPlaylistId));
  const pickerSong = songs.find((s) => s.id === pickerState.songId);

  return (
    <>
      <div className="ambient-bg">
        <div className="ambient-blob one" style={{ backgroundImage: `url('${coverUrl}')` }} />
        <div className="ambient-blob two" style={{ backgroundImage: `url('${coverUrl}')` }} />
      </div>

      {/* Floating Playlist Picker Menu */}
      <div
        ref={pickerMenuRef}
        className={`playlist-picker-menu ${pickerState.open ? 'open' : ''}`}
        style={{ left: `${pickerState.left}px`, top: `${pickerState.top}px` }}
      >
        {pickerSong && (
          <>
            <div className="picker-header">Add &quot;{pickerSong.title}&quot; to...</div>
            {playlists.map((pl) => {
              const hasSong = pl.song_ids.includes(pickerSong.id);
              const prefix = String(pl.id) === 'favorites' ? '♥ ' : '';
              return (
                <button
                  key={pl.id}
                  className="picker-item"
                  onClick={async (e) => {
                    e.stopPropagation();
                    await toggleSongInPlaylist(pl.id, pickerSong.id, hasSong);
                    setPickerState((prev) => ({ ...prev, open: false }));
                  }}
                >
                  <span>
                    {prefix}
                    {pl.name}
                  </span>
                  <span className="check">{hasSong ? '✓' : ''}</span>
                </button>
              );
            })}
            <button
              className="picker-item"
              style={{ color: 'var(--accent)', fontWeight: 600 }}
              onClick={async (e) => {
                e.stopPropagation();
                setPickerState((prev) => ({ ...prev, open: false }));
                const name = prompt('New Playlist Name:');
                if (!name || !name.trim()) return;
                const res = await apiFetch('/playlists', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ name: name.trim() }),
                });
                if (res.ok) {
                  const created = await res.json();
                  setPlaylists((prev) => [...prev, created]);
                  await toggleSongInPlaylist(created.id, pickerSong.id, false);
                }
              }}
            >
              <span>+ New Playlist…</span>
            </button>
          </>
        )}
      </div>

      {/* Sign-In Modal */}
      {!authenticated && (
        <div className="auth-overlay">
          <div className="auth-card">
            <div className="apple-auth-logo">
              <svg width="22" height="22" fill="currentColor" viewBox="0 0 24 24">
                <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z" />
              </svg>
            </div>
            <h1>{authMode === 'signup' ? 'Create Account' : 'Sign In to Music'}</h1>
            <p>Enter your credentials to stream your library.</p>
            <form className="auth-form" onSubmit={handleAuthSubmit}>
              <input
                type="text"
                placeholder="Username"
                minLength={3}
                maxLength={32}
                autoComplete="username"
                required
                value={authForm.username}
                onChange={(e) => setAuthForm({ ...authForm, username: e.target.value })}
              />
              <input
                type="password"
                placeholder="Password"
                minLength={8}
                autoComplete="current-password"
                required
                value={authForm.password}
                onChange={(e) => setAuthForm({ ...authForm, password: e.target.value })}
              />
              {authMode === 'signup' && (
                <input
                  type="text"
                  placeholder="Invite Code"
                  autoComplete="off"
                  required
                  value={authForm.invite_code}
                  onChange={(e) => setAuthForm({ ...authForm, invite_code: e.target.value })}
                />
              )}
              <label className="auth-remember">
                <input
                  type="checkbox"
                  checked={Boolean(authForm.remember_me)}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    localStorage.setItem('mp_remember_me', String(checked));
                    setAuthForm({ ...authForm, remember_me: checked });
                  }}
                />
                <span>Remember me (stay signed in for 30 days)</span>
              </label>
              <p className="auth-error" role="alert">
                {authError}
              </p>
              <button type="submit">{authMode === 'signup' ? 'Create Account' : 'Continue'}</button>
            </form>
            <p className="auth-switch">
              <span>{authMode === 'signup' ? 'Already have an account?' : 'New to Music?'}</span>{' '}
              <button
                type="button"
                onClick={() => {
                  setAuthMode(authMode === 'login' ? 'signup' : 'login');
                  setAuthError('');
                }}
              >
                {authMode === 'signup' ? 'Sign In' : 'Create Account'}
              </button>
            </p>
          </div>
        </div>
      )}

      {/* Main Player Window: Dedicated Mobile UI on mobile devices, Desktop UI untouched on computers */}
      {isMobileUi ? (
        <MobilePlayer
          authenticated={authenticated}
          username={username}
          theme={theme}
          onToggleTheme={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          onRescanLibrary={async () => {
            await apiFetch('/library/rescan', { method: 'POST' });
            await loadLibraryAndPlaylists();
          }}
          onLogout={handleLogout}
          songs={songs}
          playlists={playlists}
          selectedPlaylistId={selectedPlaylistId}
          onSelectPlaylist={(id) => setSelectedPlaylistId(id)}
          searchQuery={searchQuery}
          onSearchChange={(q) => setSearchQuery(q)}
          onCreatePlaylist={async () => {
            const name = prompt('New Playlist Name:');
            if (!name || !name.trim()) return;
            const res = await apiFetch('/playlists', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: name.trim() }),
            });
            if (res.ok) {
              const created = await res.json();
              setSelectedPlaylistId(String(created.id));
              await loadLibraryAndPlaylists();
            } else {
              const err = await res.json().catch(() => ({}));
              if (err.error) alert(err.error);
            }
          }}
          onDeletePlaylist={async () => {
            if (!selectedPlaylistId || selectedPlaylistId === 'favorites') return;
            if (!confirm('Delete this playlist?')) return;
            await apiFetch(`/playlists/${selectedPlaylistId}`, { method: 'DELETE' });
            setSelectedPlaylistId('favorites');
            await loadLibraryAndPlaylists();
          }}
          onPlayPlaylist={(ids, label) => {
            if (!ids.length) return;
            if (playbackMode === 'random' || playbackMode === 'radio') {
              setPlaybackMode('queue');
            }
            setPlaybackContext(ids, label, ids[0]);
            playSong(ids[0], { recordHistory: true });
          }}
          onShufflePlaylist={(ids, label) => {
            if (!ids.length) return;
            setPlaybackMode('random');
            const randomStartId = ids[Math.floor(Math.random() * ids.length)];
            setPlaybackContext(ids, label, randomStartId);
            playSong(randomStartId, { recordHistory: true });
          }}
          currentSong={currentSong}
          currentSongId={currentSongId}
          coverUrl={coverUrl}
          defaultCover={DEFAULT_COVER}
          onCoverError={() => setCoverUrl(DEFAULT_COVER)}
          isPlaying={isPlaying}
          isLoadingSong={isLoadingSong}
          playbackMode={playbackMode}
          onChangePlaybackMode={(m) => {
            setPlaybackMode(m);
            if (m === 'random') {
              setShuffledQueue(buildShuffledQueue(playbackQueue, currentSongId));
            } else if (m === 'radio') {
              startRadio();
            }
          }}
          playbackContextName={playbackContextName}
          currentTime={currentTime}
          duration={duration}
          bufferedPct={bufferedPct}
          onSeekRatio={(ratio) => {
            if (joinedSync && syncAudioRef.current) {
              const dur = syncAudioRef.current.getDurationSec();
              if (dur > 0) {
                sendSyncWs({ type: 'sync:transport', action: 'seek', positionSec: ratio * dur });
              }
            } else if (audioRef.current?.duration) {
              audioRef.current.currentTime = ratio * audioRef.current.duration;
            }
          }}
          onSeekToSec={(sec) => {
            if (joinedSync) {
              sendSyncWs({ type: 'sync:transport', action: 'seek', positionSec: sec });
            } else if (audioRef.current) {
              audioRef.current.currentTime = sec;
            }
          }}
          onTogglePlayPause={togglePlayPause}
          onPreviousSong={previousSong}
          onNextSong={nextSong}
          onChangeRadioSong={changeRadioSong}
          volume={volume}
          muted={muted}
          onToggleMute={() => {
            const next = !muted;
            setMuted(next);
            if (audioRef.current) audioRef.current.muted = next;
            syncAudioRef.current?.applyParams({ localMuted: next });
          }}
          onVolumeChange={(val) => {
            setVolume(val);
            setMuted(false);
            if (audioRef.current) {
              audioRef.current.volume = val;
              audioRef.current.muted = false;
            }
            syncAudioRef.current?.applyParams({ localVolume: val, localMuted: false });
            localStorage.setItem('mp_volume', String(val));
          }}
          speed={speed}
          onSpeedChange={(val) => {
            setSpeed(val);
            if (audioRef.current) audioRef.current.playbackRate = val;
            if (joinedSync) {
              sendSyncWs({ type: 'sync:transport', action: 'setSpeed', speed: val });
            }
          }}
          sleepTimer={sleepTimer}
          onSleepTimerChange={(val) => {
            setSleepTimer(val);
            if (sleepTimeoutRef.current) clearTimeout(sleepTimeoutRef.current);
            const mins = parseInt(val, 10);
            if (mins > 0) {
              sleepTimeoutRef.current = setTimeout(() => {
                if (stateRef.current.isPlaying) togglePlayPause();
                setSleepTimer('0');
              }, mins * 60 * 1000);
            }
          }}
          eqGains={eqGains}
          onEqChange={(band, val) => {
            if (isIOSRef.current && !joinedSync && !audioCtxRef.current && val !== 0) {
              initWebAudio();
            }
            const nextEq = { ...eqGains, [band]: val };
            setEqGains(nextEq);
            if (filtersRef.current[band]) filtersRef.current[band].gain.value = val;
            syncAudioRef.current?.applyParams({ eq: nextEq });
          }}
          onToggleFavorite={toggleFavoriteSong}
          onPlaySongFromList={(songId, listIds, contextLabel) => {
            setPlaybackContext(listIds, contextLabel, songId);
            playSong(songId, { recordHistory: true });
          }}
          onQueueNext={(songId) => {
            setUpNextQueue((prev) => [...prev, songId]);
            setQueuedFeedbackId(songId);
            setTimeout(() => setQueuedFeedbackId(null), 800);
          }}
          queuedFeedbackId={queuedFeedbackId}
          onOpenPicker={handleOpenPicker}
          onRemoveFromPlaylist={(plId, songId) => toggleSongInPlaylist(plId, songId, true)}
          prioritySongs={prioritySongs}
          contextSongs={contextSongs}
          onSelectPrioritySong={(idx) => {
            const nextQueue = [...upNextQueue];
            const [chosenId] = nextQueue.splice(idx, 1);
            setUpNextQueue(nextQueue);
            playSong(chosenId, { recordHistory: true });
          }}
          onRemovePrioritySong={(idx) =>
            setUpNextQueue((prev) => prev.filter((_, i) => i !== idx))
          }
          onClearPriorityQueue={() => setUpNextQueue([])}
          onSelectContextSong={(songId) => playSong(songId, { recordHistory: true })}
          onRemoveContextSong={(songId) => {
            setPlaybackQueue((prev) => prev.filter((id) => id !== songId));
            setShuffledQueue((prev) => prev.filter((id) => id !== songId));
          }}
          lyricsLines={lyricsLines}
          activeLyricIdx={activeLyricIdx}
          myDeviceId={myDeviceIdRef.current}
          myDeviceName={myDeviceName}
          syncWsConnected={syncWsConnected}
          syncReplacedByTab={syncReplacedByTab}
          onReconnectTab={() => setSyncReconnectNonce((n) => n + 1)}
          syncClockInfo={syncClockInfo}
          joinedSync={joinedSync}
          syncAudioReady={syncAudioReady}
          syncHasMic={syncHasMic}
          syncDevices={syncDevices}
          syncTransport={syncTransport}
          calProgress={calProgress}
          calMicLevel={calMicLevel}
          calResult={calResult}
          onToggleJoinSync={handleToggleJoinSync}
          onEnableMic={handleEnableSyncMic}
          onRenameDevice={handleRenameSyncDevice}
          onOpenQr={handleOpenQrModal}
          onUpdateDevice={handleUpdateSyncDevice}
          onIdentifyDevice={handleIdentifySyncDevice}
          onToggleTestMode={handleToggleSyncTestMode}
          onResetAllCal={handleResetAllSyncCal}
          onStartAutoCal={handleStartAutoCal}
          onCancelAutoCal={handleCancelAutoCal}
        />
      ) : (
      <div className="player">
        <div className="window-topbar">
          <div className="topbar-left">
            <div className="app-title">
              <svg width="16" height="16" fill="currentColor" viewBox="0 0 24 24">
                <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z" />
              </svg>
              <span>Music</span>
            </div>
            <span className="library-count">{songs.length ? `${songs.length} Songs` : ''}</span>
            {(radiostate || joinedSync || (currentSongId !== null && playbackContextName)) && (
              <span className="context-pill">
                {joinedSync
                  ? `Synced (${syncedDeviceCount || 1} speaker${syncedDeviceCount === 1 ? '' : 's'})`
                  : radiostate
                  ? 'Playing: Live Radio'
                  : `Playing from: ${playbackContextName}`}
              </span>
            )}
          </div>

          <div className="topbar-right">
            {authenticated && (
              <button
                type="button"
                className={`btn-pill sync-topbar-btn ${joinedSync ? 'primary' : ''}`}
                title="Multi-Device Coherent Speaker Sync"
                onClick={() => setActiveTab('sync')}
              >
                <span className={`sync-dot ${syncWsConnected ? 'online' : 'offline'}`} />
                <span>
                  {joinedSync
                    ? `Sync On (${syncedDeviceCount})`
                    : syncDevices.length > 1
                    ? `Sync (${syncDevices.length} devices)`
                    : 'Sync Speakers'}
                </span>
              </button>
            )}
            <button
              className="icon-circle"
              title="Rescan Library"
              onClick={async () => {
                await apiFetch('/library/rescan', { method: 'POST' });
                await loadLibraryAndPlaylists();
              }}
            >
              <svg width="14" height="14" fill="currentColor" viewBox="0 0 24 24">
                <path d="M17.65 6.35A7.958 7.958 0 0012 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0112 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z" />
              </svg>
            </button>
            <button
              className="icon-circle"
              title="Toggle Appearance"
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            >
              <svg width="14" height="14" fill="currentColor" viewBox="0 0 24 24">
                <path d="M12 2a10 10 0 1010 10A10 10 0 0012 2zm0 18a8 8 0 118-8 8 8 0 01-8 8z" />
              </svg>
            </button>
            <button
              className="icon-circle"
              title="GitHub Repository"
              onClick={() => window.open('https://github.com/ARRRsunny/music-player')}
            >
              <svg width="14" height="14" fill="currentColor" viewBox="0 0 24 24">
                <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z" />
              </svg>
            </button>
            {authenticated && (
              <div className="user-session">
                <span style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', fontWeight: 500 }}>
                  {username}
                </span>
                <button type="button" className="btn-pill" onClick={handleLogout}>
                  Sign Out
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Left Column: Focused Now Playing */}
        <div className="left">
          <div className={`cover-wrapper ${isPlaying ? 'is-playing' : ''}`}>
            <img
              id="songImage"
              crossOrigin="anonymous"
              src={coverUrl}
              alt="Album Cover"
              onDragStart={(e) => e.preventDefault()}
              onError={() => setCoverUrl(DEFAULT_COVER)}
            />
            {isLoadingSong && (
              <div className="cover-loading-badge" role="status" aria-live="polite">
                <span className="loading-spinner" />
                <span>Loading audio…</span>
              </div>
            )}
          </div>

          <div className="track-header">
            <div className="track-titles">
              <h2 id="songName">{currentSong ? currentSong.title : 'Not Playing'}</h2>
              <div className="song-meta">
                {isLoadingSong
                  ? 'Loading audio…'
                  : currentSong
                  ? `${currentSong.artist} — ${currentSong.album}`
                  : 'Select a song'}
              </div>
            </div>
            <div className="track-header-actions">
              <button
                className={`icon-circle ${currentSong?.favorite ? 'active' : ''}`}
                title="Add to Favorites Playlist"
                onClick={() => currentSongId !== null && toggleFavoriteSong(currentSongId)}
              >
                <svg width="15" height="15" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
                </svg>
              </button>
              <button
                ref={eqToggleBtnRef}
                className={`icon-circle ${eqOpen ? 'active' : ''}`}
                title="Audio Options & Mode"
                onClick={(e) => {
                  e.stopPropagation();
                  setEqOpen((prev) => !prev);
                }}
              >
                <svg width="16" height="16" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M6 10c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm12 0c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm-6 0c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z" />
                </svg>
              </button>
            </div>
          </div>

          {joinedSync &&
            syncTransport &&
            syncTransport.songId !== null &&
            syncTransport.testMode === 'none' && (
              <div className="sync-load-strip" title="Loaded status of each synced speaker">
                {syncDevices
                  .filter((d) => d.joinedSync)
                  .map((d) => {
                    const isLoaded =
                      d.loadStatus === 'loaded' && d.loadedSongId === syncTransport.songId;
                    const isErr = d.loadStatus === 'error';
                    return (
                      <span
                        key={d.deviceId}
                        className={`sync-load-chip ${
                          isLoaded ? 'loaded' : isErr ? 'error' : 'loading'
                        }`}
                      >
                        {isLoaded ? '✓' : isErr ? '✕' : '⟳'} {d.name}
                      </span>
                    );
                  })}
              </div>
            )}

          <div className="scrubber-section">
            <canvas ref={canvasRef} id="visualizer" width="278" height="18" />
            <div
              className={`progress-bar ${isLoadingSong ? 'is-loading' : ''}`}
              onClick={(e) => {
                if (radiostate) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const clickX = e.clientX - rect.left;
                const ratio = Math.max(0, Math.min(1, clickX / rect.width));
                if (joinedSync && syncAudioRef.current) {
                  const dur = syncAudioRef.current.getDurationSec();
                  if (dur > 0) {
                    sendSyncWs({ type: 'sync:transport', action: 'seek', positionSec: ratio * dur });
                  }
                } else if (audioRef.current?.duration) {
                  audioRef.current.currentTime = ratio * audioRef.current.duration;
                }
              }}
            >
              <div className="cache-progress" style={{ width: `${bufferedPct}%` }} />
              <div
                className="progress"
                style={{ width: duration ? `${(currentTime / duration) * 100}%` : '0%' }}
              />
            </div>
            <div className="time-labels">
              <span>{formatTime(currentTime)}</span>
              <span>{duration ? `-${formatTime(duration - currentTime)}` : '-0:00'}</span>
            </div>
          </div>

          <div className="transport-controls">
            <button className="transport-btn" title="Previous" onClick={previousSong}>
              <svg width="24" height="24" fill="currentColor" viewBox="0 0 24 24">
                <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
              </svg>
            </button>
            <button className="play-pause-hero" title="Play / Pause" onClick={togglePlayPause}>
              {isLoadingSong ? (
                <span className="loading-spinner dark" aria-label="Loading" />
              ) : isPlaying ? (
                <svg width="22" height="22" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
                </svg>
              ) : (
                <svg width="22" height="22" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M8 5v14l11-7z" />
                </svg>
              )}
            </button>
            <button className="transport-btn" title="Next" onClick={nextSong}>
              <svg width="24" height="24" fill="currentColor" viewBox="0 0 24 24">
                <path d="M16 18h2V6h-2M6 18l8.5-6L6 6v12z" />
              </svg>
            </button>
          </div>

          <div className="volume-row">
            <button
              title="Mute"
              style={{ opacity: muted ? 0.35 : 1 }}
              onClick={() => {
                const next = !muted;
                setMuted(next);
                if (audioRef.current) audioRef.current.muted = next;
                syncAudioRef.current?.applyParams({ localMuted: next });
              }}
            >
              <svg width="14" height="14" fill="currentColor" viewBox="0 0 24 24">
                <path d="M7 9v6h4l5 5V4l-5 5H7z" />
              </svg>
            </button>
            <input
              type="range"
              className="apple-slider"
              min="0"
              max="1"
              step="0.01"
              value={volume}
              onChange={(e) => {
                const val = parseFloat(e.target.value);
                setVolume(val);
                setMuted(false);
                if (audioRef.current) {
                  audioRef.current.volume = val;
                  audioRef.current.muted = false;
                }
                syncAudioRef.current?.applyParams({ localVolume: val, localMuted: false });
                localStorage.setItem('mp_volume', String(val));
              }}
            />
            <svg width="15" height="15" fill="currentColor" viewBox="0 0 24 24">
              <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" />
            </svg>
          </div>

          {/* Popover for Playback Mode, Speed, Timer & EQ */}
          <div ref={eqPanelRef} className={`settings-popover ${eqOpen ? 'open' : ''}`}>
            <div>
              <div className="popover-section-label">Playback Mode</div>
              <div className="segmented-control">
                {[
                  { value: 'queue', label: 'Queue' },
                  { value: 'loop', label: 'Repeat' },
                  { value: 'random', label: 'Shuffle' },
                  { value: 'once', label: 'Once' },
                  { value: 'radio', label: 'Radio' },
                ].map((m) => (
                  <label key={m.value}>
                    <input
                      type="radio"
                      name="mode"
                      value={m.value}
                      checked={playbackMode === m.value}
                      onChange={() => {
                        setPlaybackMode(m.value);
                        if (m.value === 'random') {
                          setShuffledQueue(buildShuffledQueue(playbackQueue, currentSongId));
                        } else if (m.value === 'radio') {
                          startRadio();
                        }
                      }}
                    />
                    <span className="seg-name">{m.label}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="popover-row">
              <span>Speed</span>
              <select
                className="apple-select"
                value={speed}
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  setSpeed(val);
                  if (audioRef.current) audioRef.current.playbackRate = val;
                  if (joinedSync) {
                    sendSyncWs({ type: 'sync:transport', action: 'setSpeed', speed: val });
                  }
                }}
              >
                <option value="0.75">0.75×</option>
                <option value="1">1.0×</option>
                <option value="1.25">1.25×</option>
                <option value="1.5">1.5×</option>
              </select>
              <span className="inline-label">Sleep</span>
              <select
                className="apple-select"
                value={sleepTimer}
                onChange={(e) => {
                  const val = e.target.value;
                  setSleepTimer(val);
                  if (sleepTimeoutRef.current) clearTimeout(sleepTimeoutRef.current);
                  const mins = parseInt(val, 10);
                  if (mins > 0) {
                    sleepTimeoutRef.current = setTimeout(() => {
                      if (stateRef.current.isPlaying) togglePlayPause();
                      setSleepTimer('0');
                    }, mins * 60 * 1000);
                  }
                }}
              >
                <option value="0">Off</option>
                <option value="15">15 min</option>
                <option value="30">30 min</option>
                <option value="60">60 min</option>
              </select>
            </div>

            <div>
              <div className="popover-section-label">Equalizer</div>
              <div className="popover-row">
                <span>Bass</span>
                <input
                  type="range"
                  className="apple-slider"
                  min="-12"
                  max="12"
                  step="1"
                  value={eqGains.bass}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    const nextEq = { ...eqGains, bass: val };
                    setEqGains(nextEq);
                    if (filtersRef.current.bass) filtersRef.current.bass.gain.value = val;
                    syncAudioRef.current?.applyParams({ eq: nextEq });
                  }}
                />
              </div>
              <div className="popover-row">
                <span>Mid</span>
                <input
                  type="range"
                  className="apple-slider"
                  min="-12"
                  max="12"
                  step="1"
                  value={eqGains.mid}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    const nextEq = { ...eqGains, mid: val };
                    setEqGains(nextEq);
                    if (filtersRef.current.mid) filtersRef.current.mid.gain.value = val;
                    syncAudioRef.current?.applyParams({ eq: nextEq });
                  }}
                />
              </div>
              <div className="popover-row">
                <span>Treble</span>
                <input
                  type="range"
                  className="apple-slider"
                  min="-12"
                  max="12"
                  step="1"
                  value={eqGains.treble}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    const nextEq = { ...eqGains, treble: val };
                    setEqGains(nextEq);
                    if (filtersRef.current.treble) filtersRef.current.treble.gain.value = val;
                    syncAudioRef.current?.applyParams({ eq: nextEq });
                  }}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: Unified Content View */}
        <div className="right">
          <div className="toolbar">
            <div className="nav-tabs">
              {[
                { id: 'all', label: 'Library' },
                { id: 'playlists', label: 'Playlists' },
                { id: 'upnext', label: 'Up Next' },
                { id: 'lyrics', label: 'Lyrics' },
                {
                  id: 'sync',
                  label: syncDevices.length > 1 ? `Sync (${syncDevices.length})` : 'Sync',
                },
              ].map((tab) => (
                <button
                  key={tab.id}
                  className={`tab-btn ${activeTab === tab.id ? 'active' : ''}`}
                  onClick={() => setActiveTab(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <div
              className="search-box"
              style={{
                visibility:
                  showLyricsView || showSyncView || activeTab === 'upnext' ? 'hidden' : 'visible',
              }}
            >
              <svg width="13" height="13" fill="currentColor" viewBox="0 0 24 24">
                <path d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0016 9.5 6.5 6.5 0 109.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" />
              </svg>
              <input
                type="text"
                placeholder="Search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
          </div>

          <div
            className={`playlist-bar ${!showLyricsView && activeTab === 'playlists' ? 'visible' : ''}`}
          >
            <select
              className="apple-select"
              style={{ flex: 1, height: '30px' }}
              value={selectedPlaylistId}
              onChange={(e) => setSelectedPlaylistId(e.target.value)}
            >
              {playlists.map((pl) => (
                <option key={pl.id} value={String(pl.id)}>
                  {String(pl.id) === 'favorites' ? '♥ ' : ''}
                  {pl.name} ({pl.song_ids.length})
                </option>
              ))}
            </select>
            <button
              className="btn-pill primary"
              title="Play this playlist"
              onClick={() => {
                if (!browsedSongs.length) return;
                if (playbackMode === 'random' || playbackMode === 'radio') {
                  setPlaybackMode('queue');
                }
                setPlaybackContext(
                  browsedSongs.map((s) => s.id),
                  getCurrentBrowseContextLabel(),
                  browsedSongs[0].id
                );
                playSong(browsedSongs[0].id, { recordHistory: true });
              }}
            >
              ▶ Play
            </button>
            <button
              className="btn-pill"
              title="Shuffle this playlist"
              onClick={() => {
                if (!browsedSongs.length) return;
                setPlaybackMode('random');
                const ids = browsedSongs.map((s) => s.id);
                const randomStartId = ids[Math.floor(Math.random() * ids.length)];
                setPlaybackContext(ids, getCurrentBrowseContextLabel(), randomStartId);
                playSong(randomStartId, { recordHistory: true });
              }}
            >
              ⇄ Shuffle
            </button>
            <button
              className="btn-pill"
              onClick={async () => {
                const name = prompt('New Playlist Name:');
                if (!name || !name.trim()) return;
                const res = await apiFetch('/playlists', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ name: name.trim() }),
                });
                if (res.ok) {
                  const created = await res.json();
                  setSelectedPlaylistId(String(created.id));
                  await loadLibraryAndPlaylists();
                } else {
                  const err = await res.json().catch(() => ({}));
                  if (err.error) alert(err.error);
                }
              }}
            >
              + New
            </button>
            <button
              className="btn-pill"
              disabled={
                !currentPlObj || Boolean(currentPlObj.is_system) || String(currentPlObj.id) === 'favorites'
              }
              onClick={async () => {
                if (!selectedPlaylistId || selectedPlaylistId === 'favorites') return;
                if (!confirm('Delete this playlist?')) return;
                await apiFetch(`/playlists/${selectedPlaylistId}`, { method: 'DELETE' });
                setSelectedPlaylistId('favorites');
                await loadLibraryAndPlaylists();
              }}
            >
              Delete
            </button>
          </div>

          {radiostate && (
            <div className="radio-control">
              <button
                className="icon-circle"
                title="Previous Station Track"
                onClick={() => changeRadioSong('previous')}
              >
                <svg width="15" height="15" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
                </svg>
              </button>
              <span className="radio-track">
                {currentSong ? `${currentSong.artist} — ${currentSong.title}` : 'Live Radio'}
              </span>
              <button
                className="icon-circle"
                title="Next Station Track"
                onClick={() => changeRadioSong('next')}
              >
                <svg width="15" height="15" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M16 18h2V6h-2M6 18l8.5-6L6 6v12z" />
                </svg>
              </button>
            </div>
          )}

          {!showLyricsView && !showSyncView && (
            <ul className="song-list">
              {activeTab === 'upnext' ? (
                prioritySongs.length === 0 && contextSongs.length === 0 ? (
                  <li
                    style={{
                      padding: '36px 20px',
                      color: 'var(--text-tertiary)',
                      textAlign: 'center',
                      fontSize: '0.84rem',
                    }}
                  >
                    No upcoming songs in queue.
                  </li>
                ) : (
                  <>
                    {prioritySongs.length > 0 && (
                      <>
                        <li className="queue-section-header">
                          <span>Play Next ({prioritySongs.length})</span>
                          <button className="queue-clear-btn" onClick={() => setUpNextQueue([])}>
                            Clear
                          </button>
                        </li>
                        {prioritySongs.map((song, idx) =>
                          renderSongRow(song, idx, {
                            keyPrefix: 'prio',
                            isUpNextView: true,
                            isPriorityQueue: true,
                            onSelect: () => {
                              const nextQueue = [...upNextQueue];
                              const [chosenId] = nextQueue.splice(idx, 1);
                              setUpNextQueue(nextQueue);
                              playSong(chosenId, { recordHistory: true });
                            },
                            onRemoveQueue: () => {
                              setUpNextQueue((prev) => prev.filter((_, i) => i !== idx));
                            },
                          })
                        )}
                      </>
                    )}
                    {contextSongs.length > 0 && (
                      <>
                        <li className="queue-section-header">
                          <span>
                            Continuing from {playbackContextName} •{' '}
                            {playbackMode === 'random' ? 'Shuffled' : 'In Order'}
                          </span>
                        </li>
                        {contextSongs.map((song, idx) =>
                          renderSongRow(song, idx, {
                            keyPrefix: 'ctx',
                            isUpNextView: true,
                            onSelect: (songId) => playSong(songId, { recordHistory: true }),
                            onRemoveQueue: () => {
                              setPlaybackQueue((prev) => prev.filter((id) => id !== song.id));
                              setShuffledQueue((prev) => prev.filter((id) => id !== song.id));
                            },
                          })
                        )}
                      </>
                    )}
                  </>
                )
              ) : browsedSongs.length === 0 ? (
                <li
                  style={{
                    padding: '36px 20px',
                    color: 'var(--text-tertiary)',
                    textAlign: 'center',
                    fontSize: '0.84rem',
                  }}
                >
                  {activeTab === 'playlists'
                    ? 'This playlist is empty. Click ♥ or +List on any song to add tracks.'
                    : 'No songs found.'}
                </li>
              ) : (
                browsedSongs.map((song, idx) => renderSongRow(song, idx, { keyPrefix: 'lib' }))
              )}
            </ul>
          )}

          {showSyncView && (
            <SyncPanel
              username={username}
              myDeviceId={myDeviceIdRef.current}
              myDeviceName={myDeviceName}
              wsConnected={syncWsConnected}
              replacedByTab={syncReplacedByTab}
              onReconnectTab={() => setSyncReconnectNonce((n) => n + 1)}
              clockInfo={syncClockInfo}
              joinedSync={joinedSync}
              audioReady={syncAudioReady}
              hasMic={syncHasMic}
              devices={syncDevices}
              transport={syncTransport}
              calProgress={calProgress}
              calMicLevel={calMicLevel}
              calResult={calResult}
              onToggleJoinSync={handleToggleJoinSync}
              onEnableMic={handleEnableSyncMic}
              onRenameDevice={handleRenameSyncDevice}
              onOpenQr={handleOpenQrModal}
              onUpdateDevice={handleUpdateSyncDevice}
              onIdentifyDevice={handleIdentifySyncDevice}
              onToggleTestMode={handleToggleSyncTestMode}
              onResetAllCal={handleResetAllSyncCal}
              onStartAutoCal={handleStartAutoCal}
              onCancelAutoCal={handleCancelAutoCal}
            />
          )}

          <div
            ref={lyricsContainerRef}
            className={`lyrics ${showLyricsView ? 'active-view' : ''}`}
          >
            {lyricsLines.map((line, i) => (
              <p
                key={i}
                className={i === activeLyricIdx ? 'highlight' : ''}
                style={
                  !line.synced
                    ? { filter: 'none', opacity: 0.85 }
                    : undefined
                }
                onClick={() => {
                  if (!radiostate && line.time !== null) {
                    if (joinedSync) {
                      sendSyncWs({ type: 'sync:transport', action: 'seek', positionSec: line.time });
                    } else if (audioRef.current) {
                      audioRef.current.currentTime = line.time;
                    }
                  }
                }}
              >
                {line.text}
              </p>
            ))}
          </div>
        </div>
      </div>
      )}

      <SyncQrModal
        open={qrModalOpen}
        onClose={() => setQrModalOpen(false)}
        info={qrInfo}
      />
    </>
  );
}