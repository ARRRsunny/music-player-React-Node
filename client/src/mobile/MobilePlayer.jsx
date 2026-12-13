import React, { useEffect, useRef, useState } from 'react';
import SyncPanel from '../sync/SyncPanel.jsx';
import './MobilePlayer.css';

function formatTime(sec) {
  if (!sec || isNaN(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

export default function MobilePlayer({
  // Session & theme
  authenticated,
  username,
  theme,
  onToggleTheme,
  onRescanLibrary,
  onLogout,
  // Library & playlists
  songs,
  playlists,
  selectedPlaylistId,
  onSelectPlaylist,
  searchQuery,
  onSearchChange,
  onCreatePlaylist,
  onDeletePlaylist,
  onPlayPlaylist,
  onShufflePlaylist,
  // Current track & playback
  currentSong,
  currentSongId,
  coverUrl,
  defaultCover,
  onCoverError,
  isPlaying,
  isLoadingSong,
  playbackMode,
  onChangePlaybackMode,
  playbackContextName,
  currentTime,
  duration,
  bufferedPct,
  onSeekRatio,
  onSeekToSec,
  onTogglePlayPause,
  onPreviousSong,
  onNextSong,
  onChangeRadioSong,
  // Audio controls
  volume,
  muted,
  onToggleMute,
  onVolumeChange,
  speed,
  onSpeedChange,
  sleepTimer,
  onSleepTimerChange,
  eqGains,
  onEqChange,
  // Favorites, Queue & Picker
  onToggleFavorite,
  onPlaySongFromList,
  onQueueNext,
  queuedFeedbackId,
  onOpenPicker,
  onRemoveFromPlaylist,
  prioritySongs,
  contextSongs,
  onSelectPrioritySong,
  onRemovePrioritySong,
  onClearPriorityQueue,
  onSelectContextSong,
  onRemoveContextSong,
  // Lyrics
  lyricsLines,
  activeLyricIdx,
  // Sync
  myDeviceId,
  myDeviceName,
  syncWsConnected,
  syncReplacedByTab,
  onReconnectTab,
  syncClockInfo,
  joinedSync,
  syncAudioReady,
  syncHasMic,
  syncDevices,
  syncTransport,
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
  const [mobileTab, setMobileTab] = useState('now'); // 'now' | 'library' | 'playlists' | 'lyrics' | 'sync'
  const [sheet, setSheet] = useState(null); // null | 'options' | 'queue' | 'account'
  const lyricsBoxRef = useRef(null);

  const radiostate = playbackMode === 'radio';
  const syncedDevices = syncDevices.filter((d) => d.joinedSync);
  const syncedDeviceCount = syncedDevices.length;

  // Auto-center highlighted lyric inside mobile lyrics view
  useEffect(() => {
    if (mobileTab === 'lyrics' && activeLyricIdx >= 0 && lyricsBoxRef.current) {
      const pNodes = lyricsBoxRef.current.getElementsByTagName('p');
      pNodes[activeLyricIdx]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [mobileTab, activeLyricIdx]);

  const filterSongs = (list) => {
    if (!searchQuery.trim()) return list;
    const q = searchQuery.toLowerCase();
    return list.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.artist.toLowerCase().includes(q) ||
        s.album.toLowerCase().includes(q)
    );
  };

  const currentPlObj = playlists.find((p) => String(p.id) === String(selectedPlaylistId));
  const playlistSongsRaw = currentPlObj
    ? currentPlObj.song_ids.map((id) => songs.find((s) => s.id === id)).filter(Boolean)
    : [];
  const filteredLibrary = filterSongs(songs);
  const filteredPlaylistSongs = filterSongs(playlistSongsRaw);

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  const renderMobileSongRow = (song, idx, { listIds, contextLabel, isPlaylistView = false }) => {
    const isCurrent = song.id === currentSongId;
    return (
      <li
        key={`${isPlaylistView ? 'pl' : 'lib'}-${song.id}-${idx}`}
        className={`m-song-row ${isCurrent ? 'playing' : ''}`}
        onClick={() => onPlaySongFromList(song.id, listIds, contextLabel)}
      >
        <div className="m-song-idx">
          {isCurrent && isLoadingSong ? (
            <span className="loading-spinner" />
          ) : isCurrent && isPlaying ? (
            '♫'
          ) : (
            idx + 1
          )}
        </div>
        <div className="m-song-info">
          <div className="m-song-title">{song.title}</div>
          <div className="m-song-sub">
            {song.artist}
            {song.duration > 0 ? ` · ${formatTime(song.duration)}` : ''}
          </div>
        </div>
        <div className="m-song-actions">
          <button
            type="button"
            className={`m-row-btn ${song.favorite ? 'fav-active' : ''}`}
            aria-label="Toggle Favorite"
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite(song.id);
            }}
          >
            ♥
          </button>
          <button
            type="button"
            className="m-row-btn"
            aria-label="Play Next"
            onClick={(e) => {
              e.stopPropagation();
              onQueueNext(song.id);
            }}
          >
            {queuedFeedbackId === song.id ? '✓' : '+N'}
          </button>
          <button
            type="button"
            className="m-row-btn"
            aria-label="Add to Playlist"
            onClick={(e) => onOpenPicker(song.id, e)}
          >
            ⋯
          </button>
          {isPlaylistView && (
            <button
              type="button"
              className="m-row-btn"
              aria-label="Remove from Playlist"
              onClick={(e) => {
                e.stopPropagation();
                onRemoveFromPlaylist(selectedPlaylistId, song.id);
              }}
            >
              ✕
            </button>
          )}
        </div>
      </li>
    );
  };

  return (
    <div className="mobile-shell">
      {/* Compact Mobile Top Header */}
      <header className="m-topbar">
        <div className="m-topbar-left">
          <div className="app-title">
            <svg width="16" height="16" fill="currentColor" viewBox="0 0 24 24">
              <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z" />
            </svg>
            <span>Music</span>
          </div>
          {joinedSync && (
            <button
              type="button"
              className="m-sync-chip active"
              onClick={() => setMobileTab('sync')}
            >
              <span className={`sync-dot ${syncWsConnected ? 'online' : 'offline'}`} />
              <span>Sync ({syncedDeviceCount || 1})</span>
            </button>
          )}
        </div>

        <div className="m-topbar-right">
          {!joinedSync && authenticated && (
            <button
              type="button"
              className="m-sync-chip"
              onClick={() => setMobileTab('sync')}
            >
              <span className={`sync-dot ${syncWsConnected ? 'online' : 'offline'}`} />
              <span>{syncDevices.length > 1 ? `Sync (${syncDevices.length})` : 'Sync'}</span>
            </button>
          )}
          <button
            type="button"
            className="icon-circle"
            aria-label="Account and Settings"
            onClick={() => setSheet('account')}
          >
            <svg width="15" height="15" fill="currentColor" viewBox="0 0 24 24">
              <path d="M12 12c2.7 0 4.8-2.1 4.8-4.8S14.7 2.4 12 2.4 7.2 4.5 7.2 7.2 9.3 12 12 12zm0 2.4c-3.2 0-9.6 1.6-9.6 4.8v2.4h19.2v-2.4c0-3.2-6.4-4.8-9.6-4.8z" />
            </svg>
          </button>
        </div>
      </header>

      {/* Main Scrollable View */}
      <main className="m-main">
        {/* NOW PLAYING VIEW */}
        {mobileTab === 'now' && (
          <div className="m-now-view">
            <div className={`m-cover-wrap ${isPlaying ? 'is-playing' : ''}`}>
              <img
                src={coverUrl}
                alt="Album Cover"
                crossOrigin="anonymous"
                onDragStart={(e) => e.preventDefault()}
                onError={onCoverError}
              />
              {isLoadingSong && (
                <div className="cover-loading-badge" role="status" aria-live="polite">
                  <span className="loading-spinner" />
                  <span>Loading audio…</span>
                </div>
              )}
            </div>

            <div className="m-track-header">
              <div className="m-track-titles">
                <h2>{currentSong ? currentSong.title : 'Not Playing'}</h2>
                <p>
                  {isLoadingSong
                    ? 'Loading audio…'
                    : currentSong
                    ? `${currentSong.artist} — ${currentSong.album}`
                    : 'Choose a song from Library'}
                </p>
              </div>
              <div className="m-track-btns">
                <button
                  type="button"
                  className={`icon-circle ${currentSong?.favorite ? 'active' : ''}`}
                  aria-label="Favorite"
                  onClick={() => currentSongId !== null && onToggleFavorite(currentSongId)}
                >
                  <svg width="16" height="16" fill="currentColor" viewBox="0 0 24 24">
                    <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="icon-circle"
                  aria-label="Audio Options"
                  onClick={() => setSheet('options')}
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
                <div className="sync-load-strip">
                  {syncedDevices.map((d) => {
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

            {/* Scrubber */}
            <div className="m-scrubber">
              <div
                className={`progress-bar m-progress-bar ${isLoadingSong ? 'is-loading' : ''}`}
                onClick={(e) => {
                  if (radiostate) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                  onSeekRatio(ratio);
                }}
              >
                <div className="cache-progress" style={{ width: `${bufferedPct}%` }} />
                <div className="progress" style={{ width: `${progressPct}%` }} />
              </div>
              <div className="time-labels">
                <span>{formatTime(currentTime)}</span>
                <span>{duration ? `-${formatTime(duration - currentTime)}` : '-0:00'}</span>
              </div>
            </div>

            {/* Large Touch Transport */}
            <div className="m-transport">
              <button
                type="button"
                className="m-transport-btn"
                aria-label="Previous"
                onClick={onPreviousSong}
              >
                <svg width="30" height="30" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
                </svg>
              </button>
              <button
                type="button"
                className="play-pause-hero m-play-hero"
                aria-label="Play or Pause"
                onClick={onTogglePlayPause}
              >
                {isLoadingSong ? (
                  <span className="loading-spinner dark" />
                ) : isPlaying ? (
                  <svg width="26" height="26" fill="currentColor" viewBox="0 0 24 24">
                    <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
                  </svg>
                ) : (
                  <svg width="26" height="26" fill="currentColor" viewBox="0 0 24 24">
                    <path d="M8 5v14l11-7z" />
                  </svg>
                )}
              </button>
              <button
                type="button"
                className="m-transport-btn"
                aria-label="Next"
                onClick={onNextSong}
              >
                <svg width="30" height="30" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M16 18h2V6h-2M6 18l8.5-6L6 6v12z" />
                </svg>
              </button>
            </div>

            {/* Volume & Quick Bottom Actions */}
            <div className="volume-row m-volume">
              <button
                type="button"
                style={{ opacity: muted ? 0.35 : 1 }}
                aria-label="Mute"
                onClick={onToggleMute}
              >
                <svg width="16" height="16" fill="currentColor" viewBox="0 0 24 24">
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
                onChange={(e) => onVolumeChange(parseFloat(e.target.value))}
              />
              <svg width="16" height="16" fill="currentColor" viewBox="0 0 24 24">
                <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" />
              </svg>
            </div>

            <div className="m-quick-bar">
              <button
                type="button"
                className="m-quick-btn"
                onClick={() => setMobileTab('lyrics')}
              >
                ❝ Lyrics
              </button>
              <button
                type="button"
                className="m-quick-btn"
                onClick={() => setSheet('queue')}
              >
                ☰ Up Next ({prioritySongs.length})
              </button>
              <button
                type="button"
                className={`m-quick-btn ${joinedSync ? 'active' : ''}`}
                onClick={() => setMobileTab('sync')}
              >
                🔊 {joinedSync ? `Synced (${syncedDeviceCount})` : 'Sync'}
              </button>
            </div>
          </div>
        )}

        {/* LIBRARY VIEW */}
        {mobileTab === 'library' && (
          <div className="m-list-view">
            <div className="m-sticky-bar">
              <div className="m-view-head">
                <h3>Library</h3>
                <span className="library-count">{filteredLibrary.length} Songs</span>
              </div>
              <div className="m-search-wrap">
                <svg width="14" height="14" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0016 9.5 6.5 6.5 0 109.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" />
                </svg>
                <input
                  type="search"
                  placeholder="Search songs, artists, albums"
                  value={searchQuery}
                  onChange={(e) => onSearchChange(e.target.value)}
                />
              </div>
            </div>

            <ul className="m-song-list">
              {filteredLibrary.length === 0 ? (
                <li className="m-empty">No matching songs found.</li>
              ) : (
                filteredLibrary.map((song, idx) =>
                  renderMobileSongRow(song, idx, {
                    listIds: filteredLibrary.map((s) => s.id),
                    contextLabel: searchQuery.trim()
                      ? `Library ("${searchQuery.trim()}")`
                      : 'Library',
                  })
                )
              )}
            </ul>
          </div>
        )}

        {/* PLAYLISTS VIEW */}
        {mobileTab === 'playlists' && (
          <div className="m-list-view">
            <div className="m-sticky-bar">
              <div className="m-view-head">
                <h3>Playlists</h3>
                <button type="button" className="btn-pill" onClick={onCreatePlaylist}>
                  + New
                </button>
              </div>
              <div className="m-pl-pills">
                {playlists.map((pl) => (
                  <button
                    key={pl.id}
                    type="button"
                    className={`m-pl-pill ${
                      String(pl.id) === String(selectedPlaylistId) ? 'active' : ''
                    }`}
                    onClick={() => onSelectPlaylist(String(pl.id))}
                  >
                    {String(pl.id) === 'favorites' ? '♥ ' : ''}
                    {pl.name} ({pl.song_ids.length})
                  </button>
                ))}
              </div>
              <div className="m-pl-actions">
                <button
                  type="button"
                  className="btn-pill primary"
                  disabled={!filteredPlaylistSongs.length}
                  onClick={() =>
                    onPlayPlaylist(
                      filteredPlaylistSongs.map((s) => s.id),
                      currentPlObj ? currentPlObj.name : 'Playlist'
                    )
                  }
                >
                  ▶ Play
                </button>
                <button
                  type="button"
                  className="btn-pill"
                  disabled={!filteredPlaylistSongs.length}
                  onClick={() =>
                    onShufflePlaylist(
                      filteredPlaylistSongs.map((s) => s.id),
                      currentPlObj ? currentPlObj.name : 'Playlist'
                    )
                  }
                >
                  ⇄ Shuffle
                </button>
                <button
                  type="button"
                  className="btn-pill"
                  disabled={
                    !currentPlObj ||
                    Boolean(currentPlObj.is_system) ||
                    String(currentPlObj.id) === 'favorites'
                  }
                  onClick={onDeletePlaylist}
                >
                  Delete
                </button>
              </div>
            </div>

            <ul className="m-song-list">
              {filteredPlaylistSongs.length === 0 ? (
                <li className="m-empty">
                  This playlist is empty. Tap ♥ or ⋯ on any song to add tracks.
                </li>
              ) : (
                filteredPlaylistSongs.map((song, idx) =>
                  renderMobileSongRow(song, idx, {
                    listIds: filteredPlaylistSongs.map((s) => s.id),
                    contextLabel: currentPlObj ? currentPlObj.name : 'Playlist',
                    isPlaylistView: true,
                  })
                )
              )}
            </ul>
          </div>
        )}

        {/* LYRICS VIEW */}
        {mobileTab === 'lyrics' && (
          <div className="m-lyrics-view">
            {radiostate && (
              <div className="radio-control" style={{ marginBottom: 10 }}>
                <button
                  type="button"
                  className="icon-circle"
                  onClick={() => onChangeRadioSong('previous')}
                >
                  ◀
                </button>
                <span className="radio-track">
                  {currentSong ? `${currentSong.artist} — ${currentSong.title}` : 'Live Radio'}
                </span>
                <button
                  type="button"
                  className="icon-circle"
                  onClick={() => onChangeRadioSong('next')}
                >
                  ▶
                </button>
              </div>
            )}
            <div ref={lyricsBoxRef} className="lyrics active-view m-lyrics-scroll">
              {lyricsLines.map((line, i) => (
                <p
                  key={i}
                  className={i === activeLyricIdx ? 'highlight' : ''}
                  style={!line.synced ? { filter: 'none', opacity: 0.85 } : undefined}
                  onClick={() => {
                    if (!radiostate && line.time !== null) {
                      onSeekToSec(line.time);
                    }
                  }}
                >
                  {line.text}
                </p>
              ))}
            </div>
          </div>
        )}

        {/* SYNC VIEW */}
        {mobileTab === 'sync' && (
          <div className="m-sync-view">
            <SyncPanel
              username={username}
              myDeviceId={myDeviceId}
              myDeviceName={myDeviceName}
              wsConnected={syncWsConnected}
              replacedByTab={syncReplacedByTab}
              onReconnectTab={onReconnectTab}
              clockInfo={syncClockInfo}
              joinedSync={joinedSync}
              audioReady={syncAudioReady}
              hasMic={syncHasMic}
              devices={syncDevices}
              transport={syncTransport}
              calProgress={calProgress}
              calMicLevel={calMicLevel}
              calResult={calResult}
              onToggleJoinSync={onToggleJoinSync}
              onEnableMic={onEnableMic}
              onRenameDevice={onRenameDevice}
              onOpenQr={onOpenQr}
              onUpdateDevice={onUpdateDevice}
              onIdentifyDevice={onIdentifyDevice}
              onToggleTestMode={onToggleTestMode}
              onResetAllCal={onResetAllCal}
              onStartAutoCal={onStartAutoCal}
              onCancelAutoCal={onCancelAutoCal}
            />
          </div>
        )}
      </main>

      {/* Persistent Frosted Mini-Player (when not on Now Playing tab) */}
      {mobileTab !== 'now' && (currentSong || isLoadingSong) && (
        <div className="m-mini-player" onClick={() => setMobileTab('now')}>
          <div className="m-mini-progress" style={{ width: `${progressPct}%` }} />
          <img
            src={coverUrl || defaultCover}
            alt=""
            className="m-mini-cover"
            onError={onCoverError}
          />
          <div className="m-mini-meta">
            <div className="m-mini-title">{currentSong ? currentSong.title : 'Loading…'}</div>
            <div className="m-mini-sub">
              {isLoadingSong
                ? 'Loading audio…'
                : currentSong
                ? currentSong.artist
                : playbackContextName}
            </div>
          </div>
          <button
            type="button"
            className="m-mini-btn"
            aria-label="Play or Pause"
            onClick={(e) => {
              e.stopPropagation();
              onTogglePlayPause();
            }}
          >
            {isLoadingSong ? (
              <span className="loading-spinner" />
            ) : isPlaying ? (
              '❚❚'
            ) : (
              '▶'
            )}
          </button>
          <button
            type="button"
            className="m-mini-btn"
            aria-label="Next"
            onClick={(e) => {
              e.stopPropagation();
              onNextSong();
            }}
          >
            ⏭
          </button>
        </div>
      )}

      {/* Fixed Bottom Navigation Tab Bar */}
      <nav className="m-tabbar" aria-label="Primary Navigation">
        {[
          { id: 'now', icon: '▶', label: 'Playing' },
          { id: 'library', icon: '♫', label: 'Library' },
          { id: 'playlists', icon: '≡', label: 'Lists' },
          { id: 'lyrics', icon: '❝', label: 'Lyrics' },
          {
            id: 'sync',
            icon: '🔊',
            label: syncDevices.length > 1 ? `Sync (${syncDevices.length})` : 'Sync',
          },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            className={`m-tab-item ${mobileTab === t.id ? 'active' : ''}`}
            onClick={() => setMobileTab(t.id)}
          >
            <span className="m-tab-icon">{t.icon}</span>
            <span className="m-tab-label">{t.label}</span>
          </button>
        ))}
      </nav>

      {/* Bottom Sheet: Audio Options */}
      {sheet === 'options' && (
        <div className="m-sheet-backdrop" onClick={() => setSheet(null)}>
          <div className="m-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="m-sheet-handle" />
            <div className="m-sheet-head">
              <h3>Audio Options</h3>
              <button type="button" className="btn-pill" onClick={() => setSheet(null)}>
                Done
              </button>
            </div>

            <div className="popover-section-label">Playback Mode</div>
            <div className="segmented-control" style={{ marginBottom: 14 }}>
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
                    name="mobile-mode"
                    value={m.value}
                    checked={playbackMode === m.value}
                    onChange={() => onChangePlaybackMode(m.value)}
                  />
                  <span className="seg-name">{m.label}</span>
                </label>
              ))}
            </div>

            <div className="popover-row" style={{ marginBottom: 14 }}>
              <span>Speed</span>
              <select
                className="apple-select"
                value={speed}
                onChange={(e) => onSpeedChange(parseFloat(e.target.value))}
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
                onChange={(e) => onSleepTimerChange(e.target.value)}
              >
                <option value="0">Off</option>
                <option value="15">15 min</option>
                <option value="30">30 min</option>
                <option value="60">60 min</option>
              </select>
            </div>

            <div className="popover-section-label">Equalizer</div>
            {['bass', 'mid', 'treble'].map((band) => (
              <div key={band} className="popover-row">
                <span style={{ textTransform: 'capitalize' }}>{band}</span>
                <input
                  type="range"
                  className="apple-slider"
                  min="-12"
                  max="12"
                  step="1"
                  value={eqGains[band]}
                  onChange={(e) => onEqChange(band, parseFloat(e.target.value))}
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Bottom Sheet: Up Next Queue */}
      {sheet === 'queue' && (
        <div className="m-sheet-backdrop" onClick={() => setSheet(null)}>
          <div className="m-sheet m-sheet-tall" onClick={(e) => e.stopPropagation()}>
            <div className="m-sheet-handle" />
            <div className="m-sheet-head">
              <h3>Up Next</h3>
              <button type="button" className="btn-pill" onClick={() => setSheet(null)}>
                Done
              </button>
            </div>
            <ul className="m-song-list">
              {prioritySongs.length === 0 && contextSongs.length === 0 ? (
                <li className="m-empty">No upcoming songs in queue.</li>
              ) : (
                <>
                  {prioritySongs.length > 0 && (
                    <>
                      <li className="queue-section-header">
                        <span>Play Next ({prioritySongs.length})</span>
                        <button
                          type="button"
                          className="queue-clear-btn"
                          onClick={onClearPriorityQueue}
                        >
                          Clear
                        </button>
                      </li>
                      {prioritySongs.map((song, idx) => (
                        <li
                          key={`mprio-${song.id}-${idx}`}
                          className="m-song-row"
                          onClick={() => onSelectPrioritySong(idx)}
                        >
                          <div className="m-song-idx">{idx + 1}</div>
                          <div className="m-song-info">
                            <div className="m-song-title">{song.title}</div>
                            <div className="m-song-sub">{song.artist}</div>
                          </div>
                          <button
                            type="button"
                            className="m-row-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              onRemovePrioritySong(idx);
                            }}
                          >
                            ✕
                          </button>
                        </li>
                      ))}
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
                      {contextSongs.map((song, idx) => (
                        <li
                          key={`mctx-${song.id}-${idx}`}
                          className="m-song-row"
                          onClick={() => onSelectContextSong(song.id)}
                        >
                          <div className="m-song-idx">{idx + 1}</div>
                          <div className="m-song-info">
                            <div className="m-song-title">{song.title}</div>
                            <div className="m-song-sub">{song.artist}</div>
                          </div>
                          <button
                            type="button"
                            className="m-row-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              onRemoveContextSong(song.id);
                            }}
                          >
                            ✕
                          </button>
                        </li>
                      ))}
                    </>
                  )}
                </>
              )}
            </ul>
          </div>
        </div>
      )}

      {/* Bottom Sheet: Account & App Controls */}
      {sheet === 'account' && (
        <div className="m-sheet-backdrop" onClick={() => setSheet(null)}>
          <div className="m-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="m-sheet-handle" />
            <div className="m-sheet-head">
              <h3>{authenticated ? `@${username}` : 'Account'}</h3>
              <button type="button" className="btn-pill" onClick={() => setSheet(null)}>
                Done
              </button>
            </div>
            <div className="m-menu-list">
              <button
                type="button"
                className="m-menu-item"
                onClick={() => {
                  onToggleTheme();
                  setSheet(null);
                }}
              >
                <span>Appearance</span>
                <strong>{theme === 'dark' ? 'Dark' : 'Light'}</strong>
              </button>
              <button
                type="button"
                className="m-menu-item"
                onClick={async () => {
                  await onRescanLibrary();
                  setSheet(null);
                }}
              >
                <span>Rescan Music Library</span>
                <strong>{songs.length} songs</strong>
              </button>
              <button
                type="button"
                className="m-menu-item"
                onClick={() => {
                  setSheet(null);
                  onOpenQr();
                }}
              >
                <span>Connect Another Device (QR)</span>
                <strong>→</strong>
              </button>
              {authenticated && (
                <button
                  type="button"
                  className="m-menu-item danger"
                  onClick={async () => {
                    setSheet(null);
                    await onLogout();
                  }}
                >
                  <span>Sign Out</span>
                  <strong>↗</strong>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
