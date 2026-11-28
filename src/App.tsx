import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { PillCapsule } from './components/PillCapsule';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FullSettingsView } from './components/FullSettingsView';
import { PillAppLogo } from './components/PillAppLogo';
import { AstraWakeWordDaemon } from './components/VoiceAgentOverlay';
import { fetchRealLyrics } from './utils/lyricsService';
import {
  CALLER_AVATAR_URL,
  DEFAULT_PREFERENCES,
  DEMO_AGENT_PROMPTS,
  DEMO_TRACKS,
  DESKTOP_WALLPAPER_URL,
  INITIAL_CLIPBOARD_ITEMS,
  INITIAL_REMINDERS,
  INITIAL_SYSTEM_STATE,
  INITIAL_TRAY_FILES,
} from './data/demoData';
import { WINUI_NATIVE_FILES } from './data/winuiProjectFiles';
import {
  AgentApprovalRequest,
  AudioOutputDevice,
  BuiltinPillTab,
  ClipboardItem,
  IncomingCallSession,
  MusicTrack,
  PillPreferences,
  PillTab,
  ReminderTask,
  TransientHudKind,
  TrayFileItem,
  VoiceAgentAction,
  WindowsSystemState,
} from './types/pill';
import { MediaTrackPayload } from './types/preferences';
import { configureSoundEngine, playTactilePop } from './utils/audioSynth';
import { classifyClipboardPayload, isTabEnabledInPrefs, matchesShortcutCombo } from './utils/customizationLogic';
import { SPRING_PRESETS } from './utils/springPhysics';
import { COMPLETE_STYLE_KITS, KIT_ASTRA_STYLES } from './utils/themeAndSliders';
import { createZipArchive } from './utils/zipBuilder';

const NOTES_STORAGE_KEY = 'pill_win_notes_v1';
const PREFS_STORAGE_KEY = 'pill_win_prefs_v5';

export default function App() {
  const [preferences, setPreferences] = useState<PillPreferences>(() => {
    try {
      const raw = localStorage.getItem(PREFS_STORAGE_KEY);
      if (!raw) return DEFAULT_PREFERENCES;
      const parsed = JSON.parse(raw) as Partial<PillPreferences>;
      const homeWidgets =
        parsed.homeWidgets && parsed.homeWidgets.length >= 4
          ? parsed.homeWidgets
          : DEFAULT_PREFERENCES.homeWidgets;
      const springPreset = parsed.springPreset ?? DEFAULT_PREFERENCES.springPreset;
      const customSpring = SPRING_PRESETS[springPreset] ?? DEFAULT_PREFERENCES.customSpring;
      const themeId = parsed.themeId === 'cyberpunk_neon' ? 'win11_cyan' : (parsed.themeId ?? DEFAULT_PREFERENCES.themeId);
      return {
        ...DEFAULT_PREFERENCES,
        ...parsed,
        themeId,
        stealthAutoHide: parsed.stealthAutoHide !== undefined ? parsed.stealthAutoHide : true,
        showNowPlayingInCompactPill: parsed.showNowPlayingInCompactPill !== undefined ? parsed.showNowPlayingInCompactPill : true,
        privacyMaskEnabled: false,
        revealOnEdgeTouch: parsed.revealOnEdgeTouch ?? DEFAULT_PREFERENCES.revealOnEdgeTouch,
        revealAreaWidth: parsed.revealAreaWidth ?? DEFAULT_PREFERENCES.revealAreaWidth,
        revealAreaHeight: parsed.revealAreaHeight ?? DEFAULT_PREFERENCES.revealAreaHeight,
        homeWidgets,
        springPreset,
        customSpring,
        enabledTabs: { ...DEFAULT_PREFERENCES.enabledTabs, ...(parsed.enabledTabs ?? {}) },
        customTabNames: { ...DEFAULT_PREFERENCES.customTabNames, ...(parsed.customTabNames ?? {}) },
        widgetSizes: { ...DEFAULT_PREFERENCES.widgetSizes, ...(parsed.widgetSizes ?? {}) },
        controlTileSizes: {
          ...DEFAULT_PREFERENCES.controlTileSizes,
          ...(parsed.controlTileSizes ?? {}),
        },
        featureFlags: { ...DEFAULT_PREFERENCES.featureFlags, ...(parsed.featureFlags ?? {}) },
        enabledAgents: { ...DEFAULT_PREFERENCES.enabledAgents, ...(parsed.enabledAgents ?? {}) },
      };
    } catch {
      return DEFAULT_PREFERENCES;
    }
  });

  // Dynamic Island Core State
  const [isExpanded, setIsExpanded] = useState(false);
  const [activeTab, setActiveTab] = useState<PillTab>('home');
  const [isLauncherOpen, setIsLauncherOpen] = useState(false);
  const [stealthRevealedByShortcut, setStealthRevealedByShortcut] = useState(false);
  const [isVoiceAgentOpen, setIsVoiceAgentOpen] = useState(false);

  // Media Player State
  const [trackIndex, setTrackIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(true);
  const [trackProgressSec, setTrackProgressSec] = useState(48);
  const [audioDevice, setAudioDevice] = useState<AudioOutputDevice>('Surface Studio Speakers');

  // Secondary Live Activity: Countdown Timer
  const [timerRemainingSec, setTimerRemainingSec] = useState<number | null>(null);
  const [timerTotalSec, setTimerTotalSec] = useState<number>(300);

  // Windows System & Power Telemetry State
  const [systemState, setSystemState] = useState<WindowsSystemState>(INITIAL_SYSTEM_STATE);

  // Transient System HUD Morphs
  const [transientHud, setTransientHud] = useState<TransientHudKind>('none');
  const [volumeLevel, setVolumeLevel] = useState(72);
  const [brightnessLevel, setBrightnessLevel] = useState(86);
  const [callSession, setCallSession] = useState<IncomingCallSession | null>(null);
  const [agentRequest, setAgentRequest] = useState<AgentApprovalRequest | null>(null);
  const agentPromptCursorRef = useRef(0);
  const hudTimeoutRef = useRef<number | null>(null);
  const collapseTimerRef = useRef<number | null>(null);

  // Quick Windows Controls
  const [keepAwake, setKeepAwake] = useState(false);
  const [micMuted, setMicMuted] = useState(false);
  const [nightLight, setNightLight] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  // Productivity Data: Tray, Universal A–Z Clipboard, Notes, Reminders
  // Start with empty arrays or user-saved data; never force placeholder files on restart
  const [trayFiles, setTrayFiles] = useState<TrayFileItem[]>(() => {
    try {
      const saved = localStorage.getItem('pill_tray_files');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  });
  const [clipboardItems, setClipboardItems] = useState<ClipboardItem[]>(() => {
    try {
      const saved = localStorage.getItem('pill_clipboard_items');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  });
  const [reminders, setReminders] = useState<ReminderTask[]>(INITIAL_REMINDERS);
  const [noteContent, setNoteContent] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(NOTES_STORAGE_KEY);
      return (
        saved ??
        '# WinUI 3 Pill Checklist\n\n> Keep idle working set < 13 MB with `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` active.\n\n## Key Points\n- Verify 60fps 3D Siri Silk-Ribbon Sphere inside morphed Pill\n- Test `Notedown` live voice/call Markdown notes & `Assist` live Q&A'
      );
    } catch {
      return '';
    }
  });

  const [wallpaperError, setWallpaperError] = useState(false);
  const [liveMediaTrack, setLiveMediaTrack] = useState<MediaTrackPayload | null>(null);
  const liveMediaTrackRef = useRef<MediaTrackPayload | null>(null);
  liveMediaTrackRef.current = liveMediaTrack;

  const [liveLyrics, setLiveLyrics] = useState<string[]>([]);
  const lastFetchedTitleRef = useRef('');

  useEffect(() => {
    if (liveMediaTrack?.title && liveMediaTrack.title !== lastFetchedTitleRef.current) {
      lastFetchedTitleRef.current = liveMediaTrack.title;
      fetchRealLyrics(liveMediaTrack.title, liveMediaTrack.artist || '')
        .then((lines) => setLiveLyrics(lines))
        .catch(() => setLiveLyrics([]));
    } else if (!liveMediaTrack?.title) {
      lastFetchedTitleRef.current = '';
      setLiveLyrics([]);
    }
  }, [liveMediaTrack?.title, liveMediaTrack?.artist]);

  useEffect(() => {
    try {
      localStorage.setItem('pill_tray_files', JSON.stringify(trayFiles));
    } catch {}
  }, [trayFiles]);

  useEffect(() => {
    try {
      localStorage.setItem('pill_clipboard_items', JSON.stringify(clipboardItems));
    } catch {}
  }, [clipboardItems]);

  const currentTrack: MusicTrack = liveMediaTrack
    ? {
        id: 'live-gsmtc-track',
        title: liveMediaTrack.title,
        artist: liveMediaTrack.artist || 'Unknown Artist',
        album: liveMediaTrack.album || 'Windows Media',
        durationSec:
          typeof liveMediaTrack.duration_sec === 'number' && liveMediaTrack.duration_sec > 0
            ? Math.round(liveMediaTrack.duration_sec)
            : 180,
        coverUrl: liveMediaTrack.thumbnail_data_url || DEMO_TRACKS[0].coverUrl,
        accentHex: '#38bdf8',
        secondaryHex: '#a78bfa',
        lyrics: liveLyrics,
      }
    : (DEMO_TRACKS[trackIndex] ?? DEMO_TRACKS[0]);

  // Sync sound engine profile & volume + persist preferences
  useEffect(() => {
    configureSoundEngine(preferences.soundProfile, preferences.soundVolume);
    try {
      localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(preferences));
    } catch {
      // Ignore quota
    }
  }, [preferences]);

  // Ensure activeTab is always an enabled built-in or custom widget tab
  useEffect(() => {
    if (!isTabEnabledInPrefs(activeTab, preferences)) {
      const firstEnabled =
        preferences.tabOrder.find((t) => isTabEnabledInPrefs(t, preferences)) ?? 'home';
      setActiveTab(firstEnabled);
    }
  }, [
    preferences.enabledTabs,
    preferences.tabOrder,
    preferences.customWidgetTabs,
    preferences.aiEnabled,
    activeTab,
  ]);

  const showTransientToast = useCallback((message: string) => {
    setStatusBanner(message);
    window.setTimeout(() => {
      setStatusBanner((curr) => (curr === message ? null : curr));
    }, 2400);
  }, []);

  const updatePreferences = useCallback((patch: Partial<PillPreferences>) => {
    setPreferences((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(next));
      } catch {}
      if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
        import('@tauri-apps/api/core').then(({ invoke }) => {
          const payloadStr = JSON.stringify(next);
          invoke('broadcast_preferences_sync', {
            preferencesJson: payloadStr,
            preferences_json: payloadStr,
            prefs_json: payloadStr,
          }).catch(() => {});
          if (patch.anchorPosition) {
            invoke('reposition_pill_window', { anchor: patch.anchorPosition }).catch(() => {});
          }
          if (patch.themeId) {
            invoke('update_window_theme_icon', { themeId: patch.themeId }).catch(() => {});
          }
          if (
            patch.revealAreaWidth !== undefined ||
            patch.revealAreaHeight !== undefined ||
            patch.revealOnEdgeTouch !== undefined
          ) {
            invoke('update_pill_reveal_settings', {
              width: next.revealAreaWidth ?? 140,
              height: next.revealAreaHeight ?? 4,
              enabled: next.revealOnEdgeTouch ?? true,
            }).catch(() => {});
          }
        }).catch(() => {});
      }
      return next;
    });
  }, []);

  // Listen for storage event across browser / Webview tabs
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === PREFS_STORAGE_KEY && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue);
          setPreferences((prev) => ({ ...prev, ...parsed }));
        } catch {}
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Synchronize OS Taskbar icon with active theme
  useEffect(() => {
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      import('@tauri-apps/api/core')
        .then(({ invoke }) => {
          invoke('update_window_theme_icon', { themeId: preferences.themeId }).catch(() => {});
        })
        .catch(() => {});
    }
  }, [preferences.themeId]);

  // Synchronize Screen-Edge Auto-Reveal Hit Bounds (Length & Height limit) with Rust
  useEffect(() => {
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      import('@tauri-apps/api/core')
        .then(({ invoke }) => {
          invoke('update_pill_reveal_settings', {
            width: preferences.revealAreaWidth ?? 140,
            height: preferences.revealAreaHeight ?? 4,
            enabled: preferences.revealOnEdgeTouch ?? true,
          }).catch(() => {});
        })
        .catch(() => {});
    }
  }, [preferences.revealAreaWidth, preferences.revealAreaHeight, preferences.revealOnEdgeTouch]);

  // Restore persistent preferences from disk on initial startup
  useEffect(() => {
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      import('@tauri-apps/api/core').then(({ invoke }) => {
        invoke<string | null>('get_saved_preferences').then((savedJson) => {
          if (savedJson) {
            try {
              const diskPrefs = JSON.parse(savedJson) as Partial<PillPreferences>;
              if (diskPrefs.themeId === 'cyberpunk_neon') {
                diskPrefs.themeId = 'win11_cyan';
                diskPrefs.tileSurfaceStyle = 'fluent_glass';
                diskPrefs.musicSliderStyle = 'fused_liquid_ribbon';
                diskPrefs.controlSliderStyle = 'win11_fluent';
                diskPrefs.iconPack = 'fluent_outline';
              }
              if (diskPrefs.stealthAutoHide === undefined) {
                diskPrefs.stealthAutoHide = true;
              }
              if (diskPrefs.showNowPlayingInCompactPill === undefined) {
                diskPrefs.showNowPlayingInCompactPill = true;
              }
              setPreferences((prev) => {
                const merged = { ...prev, ...diskPrefs };
                try {
                  localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(merged));
                } catch {}
                return merged;
              });
            } catch {}
          } else {
            // Seed disk preferences file with current preferences immediately!
            invoke('save_user_preferences', {
              preferencesJson: JSON.stringify(preferences),
            }).catch(() => {});
          }
        }).catch(() => {});
      }).catch(() => {});
    }
  }, []);

  const updateSystemState = useCallback((patch: Partial<WindowsSystemState>) => {
    setSystemState((prev) => ({ ...prev, ...patch }));
  }, []);

  // Throttled Hardware slider handlers wired to static Tauri invoke
  const lastVolIpcRef = useRef<number>(0);
  const pendingVolTimeoutRef = useRef<number | null>(null);

  const handleChangeVolume = useCallback((val: number) => {
    setVolumeLevel(val);
    const volScalar = Math.max(0, Math.min(1, val / 100));
    const now = Date.now();
    const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    if (!isTauri) return;

    if (now - lastVolIpcRef.current >= 35) {
      lastVolIpcRef.current = now;
      if (pendingVolTimeoutRef.current !== null) {
        window.clearTimeout(pendingVolTimeoutRef.current);
        pendingVolTimeoutRef.current = null;
      }
      invoke('set_master_volume', {
        level0To1: volScalar,
        level_0_to_1: volScalar,
      }).catch(() => {});
    } else {
      if (pendingVolTimeoutRef.current !== null) {
        window.clearTimeout(pendingVolTimeoutRef.current);
      }
      pendingVolTimeoutRef.current = window.setTimeout(() => {
        lastVolIpcRef.current = Date.now();
        invoke('set_master_volume', {
          level0To1: volScalar,
          level_0_to_1: volScalar,
        }).catch(() => {});
        pendingVolTimeoutRef.current = null;
      }, 40);
    }
  }, []);

  const lastBrightnessIpcRef = useRef<number>(0);
  const pendingBrightnessTimeoutRef = useRef<number | null>(null);

  const handleChangeBrightness = useCallback((val: number) => {
    setBrightnessLevel(val);
    const clamped = Math.max(0, Math.min(100, Math.round(val)));
    const now = Date.now();
    const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    if (!isTauri) return;

    if (now - lastBrightnessIpcRef.current >= 50) {
      lastBrightnessIpcRef.current = now;
      if (pendingBrightnessTimeoutRef.current !== null) {
        window.clearTimeout(pendingBrightnessTimeoutRef.current);
        pendingBrightnessTimeoutRef.current = null;
      }
      invoke('set_display_brightness', {
        levelPct: clamped,
        level_pct: clamped,
      }).catch(() => {});
    } else {
      if (pendingBrightnessTimeoutRef.current !== null) {
        window.clearTimeout(pendingBrightnessTimeoutRef.current);
      }
      pendingBrightnessTimeoutRef.current = window.setTimeout(() => {
        lastBrightnessIpcRef.current = Date.now();
        invoke('set_display_brightness', {
          levelPct: clamped,
          level_pct: clamped,
        }).catch(() => {});
        pendingBrightnessTimeoutRef.current = null;
      }, 55);
    }
  }, []);

  const handleToggleKeepAwake = useCallback(() => {
    setKeepAwake((prev) => {
      const next = !prev;
      if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
        import('@tauri-apps/api/core')
          .then(({ invoke }) => {
            invoke('set_keep_awake', { enable: next }).catch(() => {});
          })
          .catch(() => {});
      }
      showTransientToast(
        next ? 'Keep Awake active (ES_DISPLAY_REQUIRED)' : 'Keep Awake disabled'
      );
      return next;
    });
  }, [showTransientToast]);

  const handleToggleMicMuted = useCallback(() => {
    setMicMuted((prev) => {
      const next = !prev;
      if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
        import('@tauri-apps/api/core')
          .then(({ invoke }) => {
            invoke('toggle_mic_mute', { mute: next }).catch(() => {});
          })
          .catch(() => {});
      }
      return next;
    });
  }, []);

  const handleToggleNightLight = useCallback(() => {
    setNightLight((prev) => {
      const next = !prev;
      if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
        import('@tauri-apps/api/core')
          .then(({ invoke }) => {
            invoke<boolean>('toggle_night_light')
              .then((actual) => {
                if (typeof actual === 'boolean') {
                  setNightLight(actual);
                }
              })
              .catch(() => {});
          })
          .catch(() => {});
      }
      return next;
    });
  }, []);

  // Fetch initial hardware states from Windows 11 on startup
  useEffect(() => {
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      import('@tauri-apps/api/core')
        .then(({ invoke }) => {
          invoke<number>('get_display_brightness')
            .then((b) => {
              if (typeof b === 'number' && !Number.isNaN(b)) {
                setBrightnessLevel(b);
              }
            })
            .catch(() => {});

          invoke<any>('get_system_telemetry')
            .then((telem) => {
              if (telem) {
                if (typeof telem.master_volume === 'number' && !Number.isNaN(telem.master_volume)) {
                  setVolumeLevel(Math.round(telem.master_volume * 100));
                }
                if (typeof telem.night_light_enabled === 'boolean') {
                  setNightLight(telem.night_light_enabled);
                }
                const wifiOn = typeof telem.wifi_enabled === 'boolean'
                  ? telem.wifi_enabled
                  : (typeof telem.wifiEnabled === 'boolean' ? telem.wifiEnabled : undefined);
                const wifiSsid = telem.wifi_ssid || telem.wifiSsid;
                const btOn = typeof telem.bluetooth_enabled === 'boolean'
                  ? telem.bluetooth_enabled
                  : (typeof telem.bluetoothEnabled === 'boolean' ? telem.bluetoothEnabled : undefined);
                const airOn = typeof telem.airplane_mode === 'boolean'
                  ? telem.airplane_mode
                  : (typeof telem.airplaneMode === 'boolean' ? telem.airplaneMode : undefined);
                const bright = typeof telem.brightness_pct === 'number'
                  ? telem.brightness_pct
                  : (typeof telem.brightnessPct === 'number' ? telem.brightnessPct : undefined);

                setSystemState((prev) => ({
                  ...prev,
                  ...(wifiOn !== undefined ? { wifiEnabled: wifiOn } : {}),
                  ...(wifiSsid ? { wifiSsid } : {}),
                  ...(btOn !== undefined ? { bluetoothEnabled: btOn } : {}),
                  ...(airOn !== undefined ? { airplaneMode: airOn } : {}),
                }));
                if (bright !== undefined && !Number.isNaN(bright)) {
                  setBrightnessLevel(bright);
                }
              }
            })
            .catch(() => {});

          invoke<boolean>('get_mic_mute')
            .then((m) => {
              if (typeof m === 'boolean') {
                setMicMuted(m);
              }
            })
            .catch(() => {});

          invoke<boolean>('get_dnd_state')
            .then((d) => {
              if (typeof d === 'boolean') {
                setSystemState((prev) => ({ ...prev, dndEnabled: d }));
              }
            })
            .catch(() => {});

          invoke<string>('get_nearby_sharing_mode')
            .then((mode) => {
              if (mode === 'off' || mode === 'my_devices' || mode === 'everyone') {
                setSystemState((prev) => ({ ...prev, nearbyShare: mode }));
              }
            })
            .catch(() => {});
        })
        .catch(() => {});
    }
  }, []);

  const summonAstraInPill = useCallback(() => {
    if (!preferences.aiEnabled) {
      showTransientToast('Astra & AI features are disabled in Settings');
      return;
    }
    setTransientHud('none');
    setIsExpanded(false);
    setIsVoiceAgentOpen((prev) => {
      const next = !prev;
      playTactilePop(next ? 'expand' : 'collapse');
      return next;
    });
  }, [preferences.aiEnabled, showTransientToast]);

  const executeVoiceAgentActions = useCallback(
    (actions: VoiceAgentAction[]) => {
      if (!actions || actions.length === 0) return;
      const summaries: string[] = [];

      for (const action of actions) {
        const args = action.args ?? {};
        switch (action.name) {
          case 'setWindowsToggle': {
            const setting = String(args.setting || '').toLowerCase();
            const enabled = Boolean(args.enabled);
            if (setting === 'wifi') {
              setSystemState((p) => ({ ...p, wifiEnabled: enabled }));
            } else if (setting === 'bluetooth') {
              setSystemState((p) => ({ ...p, bluetoothEnabled: enabled }));
            } else if (setting === 'airplane') {
              setSystemState((p) => ({
                ...p,
                airplaneMode: enabled,
                wifiEnabled: enabled ? false : p.wifiEnabled,
                bluetoothEnabled: enabled ? false : p.bluetoothEnabled,
              }));
            } else if (setting === 'nightlight') {
              setNightLight(enabled);
            } else if (setting === 'saver') {
              setSystemState((p) => ({ ...p, batterySaver: enabled }));
            } else if (setting === 'captions') {
              setSystemState((p) => ({ ...p, liveCaptions: enabled }));
            } else if (setting === 'hotspot') {
              setSystemState((p) => ({ ...p, hotspotEnabled: enabled }));
            } else if (setting === 'dnd') {
              setSystemState((p) => ({ ...p, dndEnabled: enabled }));
            } else if (setting === 'mic') {
              setMicMuted(!enabled);
            } else if (setting === 'awake') {
              setKeepAwake(enabled);
            } else if (setting === 'spatial') {
              setSystemState((p) => ({ ...p, spatialAudio: enabled }));
            } else if (setting === 'privacy') {
              setPreferences((p) => ({ ...p, privacyMaskEnabled: enabled }));
            }
            summaries.push(action.summary || `${setting} ${enabled ? 'On' : 'Off'}`);
            break;
          }
          case 'setSystemLevel': {
            const target = String(args.target || '').toLowerCase();
            const level = Math.max(0, Math.min(100, Math.round(Number(args.level ?? 50))));
            if (target === 'volume') setVolumeLevel(level);
            if (target === 'brightness') setBrightnessLevel(level);
            summaries.push(action.summary || `${target} ${level}%`);
            break;
          }
          case 'controlMedia': {
            const cmd = String(args.command || '').toLowerCase();
            if (cmd === 'play') setIsPlaying(true);
            else if (cmd === 'pause') setIsPlaying(false);
            else if (cmd === 'next') {
              setTrackIndex((idx) => (idx + 1) % DEMO_TRACKS.length);
              setTrackProgressSec(0);
            } else if (cmd === 'previous') {
              setTrackIndex((idx) => (idx - 1 + DEMO_TRACKS.length) % DEMO_TRACKS.length);
              setTrackProgressSec(0);
            }
            summaries.push(action.summary || `Media: ${cmd}`);
            break;
          }
          case 'manageTimer': {
            const timerAct = String(args.action || '').toLowerCase();
            if (timerAct === 'cancel') {
              setTimerRemainingSec(null);
            } else {
              const sec = Math.max(10, Math.round(Number(args.seconds ?? 300)));
              setTimerTotalSec(sec);
              setTimerRemainingSec(sec);
            }
            summaries.push(action.summary || `Timer ${timerAct}`);
            break;
          }
          case 'applyStyleKit': {
            const kitId = String(args.kitId || '');
            const kit = COMPLETE_STYLE_KITS.find((k) => k.id === kitId);
            if (kit) {
              setPreferences((prev) => ({
                ...prev,
                themeId: kit.themeId,
                musicSliderStyle: kit.musicSliderStyle,
                controlSliderStyle: kit.controlSliderStyle,
                tileSurfaceStyle: kit.tileSurfaceStyle,
                iconPack: kit.iconPack,
                innerCapsuleRadius: kit.innerCapsuleRadius,
                edgeLightProfile: kit.edgeLightProfile,
                soundProfile: kit.soundProfile,
                astraOrbStyle: KIT_ASTRA_STYLES[kit.id] || 'siri_rainbow',
                featureFlags: {
                  ...prev.featureFlags,
                  edgeLighting: kit.edgeLightProfile !== 'off',
                },
              }));
              summaries.push(action.summary || `Style Kit: ${kit.title}`);
            }
            break;
          }
          case 'openIslandView': {
            const view = String(args.view || 'home') as PillTab | 'settings';
            setIsVoiceAgentOpen(false);
            if (view === 'settings') {
              setIsExpanded(false);
              const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
              if (isTauri) {
                import('@tauri-apps/api/core').then(({ invoke }) => {
                  invoke('open_settings_window').catch(() => {
                    setIsSettingsModalOpen(true);
                  });
                });
              } else {
                setIsSettingsModalOpen(true);
              }
            } else {
              setIsLauncherOpen(false);
              setActiveTab(view);
              setIsExpanded(true);
            }
            summaries.push(action.summary || `Opened ${view}`);
            break;
          }
          case 'addQuickNoteOrReminder': {
            const kind = String(args.kind || 'note');
            const text = String(args.text || '').trim();
            if (text) {
              if (kind === 'reminder') {
                setReminders((prev) => [
                  { id: `rem-${Date.now()}`, title: text, dueTime: 'Today', completed: false },
                  ...prev,
                ]);
              } else {
                setNoteContent((prev) => (prev ? `${prev}\n- ${text}` : `- ${text}`));
              }
              summaries.push(action.summary || `Saved ${kind}`);
            }
            break;
          }
          default:
            break;
        }
      }

      if (summaries.length > 0) {
        playTactilePop('confirm');
        showTransientToast(`Astra executed: ${summaries.join(' · ')}`);
      }
    },
    [showTransientToast]
  );

  // Global Keyboard Shortcut Listener: Alt+L (Summon Island) & Alt+V (Morph Pill into Astra)
  useEffect(() => {
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      const targetEl = e.target as HTMLElement | null;
      const isTextInput =
        targetEl &&
        (targetEl.tagName === 'INPUT' ||
          targetEl.tagName === 'TEXTAREA' ||
          targetEl.isContentEditable);
      if (isTextInput && !e.altKey && !e.ctrlKey && !e.metaKey) {
        return;
      }

      if (matchesShortcutCombo(e, preferences.voiceAgentShortcut)) {
        e.preventDefault();
        if (!preferences.aiEnabled) {
          showTransientToast('Astra & AI features are disabled in Settings');
          return;
        }
        setIsExpanded(false);
        setIsVoiceAgentOpen((prev) => {
          const next = !prev;
          playTactilePop(next ? 'expand' : 'collapse');
          return next;
        });
        return;
      }

      if (matchesShortcutCombo(e, preferences.toggleShortcut)) {
        e.preventDefault();
        setStealthRevealedByShortcut(true);
        setIsVoiceAgentOpen(false);
        setIsExpanded((prev) => {
          const next = !prev;
          playTactilePop(next ? 'expand' : 'collapse');
          if (!next) {
            window.setTimeout(() => setStealthRevealedByShortcut(false), 1800);
          }
          return next;
        });
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, [
    preferences.toggleShortcut,
    preferences.voiceAgentShortcut,
    preferences.aiEnabled,
    showTransientToast,
  ]);

  useEffect(() => {
    try {
      localStorage.setItem(NOTES_STORAGE_KEY, noteContent);
    } catch {
      // Ignore
    }
  }, [noteContent]);

  // 1Hz Media, Timer, Call & Live System Telemetry / GSMTC Ticker
  useEffect(() => {
    const interval = window.setInterval(() => {
      if (isPlaying && preferences.featureFlags.nowPlaying) {
        setTrackProgressSec((prev) => {
          if (liveMediaTrackRef.current) {
            // Live GSMTC track active: do not auto-advance demo tracks or wrap to next track
            if (currentTrack.durationSec > 0 && prev + 1 >= currentTrack.durationSec) {
              return currentTrack.durationSec;
            }
            return prev + 1;
          }
          if (prev + 1 >= currentTrack.durationSec) {
            setTrackIndex((idx) => (idx + 1) % DEMO_TRACKS.length);
            return 0;
          }
          return prev + 1;
        });
      }

      setTimerRemainingSec((prev) => {
        if (prev === null) return null;
        if (prev <= 1) {
          playTactilePop('notification');
          return null;
        }
        return prev - 1;
      });

      setCallSession((prev) => {
        if (!prev || !prev.isAccepted) return prev;
        return { ...prev, elapsedSec: prev.elapsedSec + 1 };
      });

      if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
        import('@tauri-apps/api/core').then(({ invoke }) => {
          // Live hardware telemetry poll
          invoke<any>('get_system_telemetry').then((telem) => {
            if (telem) {
              setSystemState((prev) => {
                const down = typeof telem.netDownMbps === 'number'
                  ? telem.netDownMbps
                  : (typeof telem.net_down_mbps === 'number' ? telem.net_down_mbps : prev.netDownMbps);
                const up = typeof telem.netUpMbps === 'number'
                  ? telem.netUpMbps
                  : (typeof telem.net_up_mbps === 'number' ? telem.net_up_mbps : prev.netUpMbps);
                const cpu = typeof telem.cpuUsagePct === 'number'
                  ? telem.cpuUsagePct
                  : (typeof telem.cpu_usage_pct === 'number' ? telem.cpu_usage_pct : prev.cpuUsagePct);
                const ramUsed = typeof telem.ramUsedGb === 'number'
                  ? telem.ramUsedGb
                  : (typeof telem.ram_used_gb === 'number' ? telem.ram_used_gb : prev.systemRamUsedGb);
                const ramTotal = typeof telem.ramTotalGb === 'number'
                  ? telem.ramTotalGb
                  : (typeof telem.ram_total_gb === 'number' ? telem.ram_total_gb : prev.systemRamTotalGb);
                const pillRam = typeof telem.pillNativeRamMb === 'number'
                  ? telem.pillNativeRamMb
                  : (typeof telem.pill_native_ram_mb === 'number' ? telem.pill_native_ram_mb : prev.pillNativeRamMb);
                const gpu = typeof telem.gpuUsagePct === 'number'
                  ? telem.gpuUsagePct
                  : (typeof telem.gpu_usage_pct === 'number' ? telem.gpu_usage_pct : prev.gpuUsagePct);
                const gpuT = typeof telem.gpuTempC === 'number'
                  ? telem.gpuTempC
                  : (typeof telem.gpu_temp_c === 'number' ? telem.gpu_temp_c : prev.gpuTempC);
                const batt = typeof telem.batteryPct === 'number'
                  ? telem.batteryPct
                  : (typeof telem.battery_pct === 'number' ? telem.battery_pct : prev.batteryPct);
                const isChg = typeof telem.isCharging === 'boolean'
                  ? telem.isCharging
                  : (typeof telem.is_charging === 'boolean' ? telem.is_charging : prev.isCharging);
                const watts = typeof telem.pdWatts === 'number'
                  ? telem.pdWatts
                  : (typeof telem.pd_watts === 'number' ? telem.pd_watts : prev.chargingWatts);

                const nextPeak = Math.max(prev.netPeakDownMbps, down);
                const nextHistoryDown = [...prev.netHistoryDown.slice(-29), down];
                const nextHistoryUp = [...prev.netHistoryUp.slice(-29), up];

                return {
                  ...prev,
                  cpuUsagePct: cpu,
                  systemRamUsedGb: ramUsed,
                  systemRamTotalGb: ramTotal,
                  pillNativeRamMb: pillRam,
                  gpuUsagePct: gpu,
                  gpuTempC: gpuT,
                  batteryPct: batt,
                  isCharging: isChg,
                  chargingWatts: watts,
                  netDownMbps: down,
                  netUpMbps: up,
                  netPeakDownMbps: nextPeak,
                  netHistoryDown: nextHistoryDown,
                  netHistoryUp: nextHistoryUp,
                  sessionDownGb: Number((prev.sessionDownGb + down / 8000 / 8).toFixed(2)),
                  localIpv4: telem.localIpv4 || telem.local_ipv4 || prev.localIpv4,
                  publicIp: telem.publicIp || telem.public_ip || prev.publicIp,
                  gatewayIp: telem.gatewayIp || telem.gateway_ip || prev.gatewayIp,
                  dnsServer: telem.dnsServer || telem.dns_server || prev.dnsServer,
                  ispName: telem.ispName || telem.isp_name || prev.ispName,
                  pingMs: typeof telem.pingMs === 'number' ? telem.pingMs : (typeof telem.ping_ms === 'number' ? telem.ping_ms : prev.pingMs),
                  jitterMs: typeof telem.jitterMs === 'number' ? telem.jitterMs : (typeof telem.jitter_ms === 'number' ? telem.jitter_ms : prev.jitterMs),
                  wifiEnabled: typeof telem.wifi_enabled === 'boolean'
                    ? telem.wifi_enabled
                    : (typeof telem.wifiEnabled === 'boolean' ? telem.wifiEnabled : prev.wifiEnabled),
                  wifiSsid: telem.wifi_ssid || telem.wifiSsid || prev.wifiSsid,
                  bluetoothEnabled: typeof telem.bluetooth_enabled === 'boolean'
                    ? telem.bluetooth_enabled
                    : (typeof telem.bluetoothEnabled === 'boolean' ? telem.bluetoothEnabled : prev.bluetoothEnabled),
                  airplaneMode: typeof telem.airplane_mode === 'boolean'
                    ? telem.airplane_mode
                    : (typeof telem.airplaneMode === 'boolean' ? telem.airplaneMode : prev.airplaneMode),
                };
              });

              if (typeof telem.master_volume === 'number' && !Number.isNaN(telem.master_volume)) {
                setVolumeLevel(Math.round(telem.master_volume * 100));
              }
              if (typeof telem.night_light_enabled === 'boolean') {
                setNightLight(telem.night_light_enabled);
              }
              const bright = typeof telem.brightness_pct === 'number'
                ? telem.brightness_pct
                : (typeof telem.brightnessPct === 'number' ? telem.brightnessPct : undefined);
              if (bright !== undefined && !Number.isNaN(bright)) {
                setBrightnessLevel(bright);
              }
            }
          }).catch(() => {});

          // Poll active GSMTC session every 1000ms
          invoke<MediaTrackPayload | null>('get_current_media_track').then((track) => {
            if (track && track.title) {
              setLiveMediaTrack(track);
              if (typeof track.is_playing === 'boolean') {
                setIsPlaying(track.is_playing);
              }
              if (typeof track.position_sec === 'number' && !Number.isNaN(track.position_sec)) {
                setTrackProgressSec(Math.round(track.position_sec));
              }
            } else {
              setLiveMediaTrack(null);
            }
          }).catch(() => {});
        }).catch(() => {});
      } else {
        // Fallback simulation when outside Tauri
        setSystemState((prev) => {
          const nextDown = prev.wifiEnabled
            ? Number(
                Math.max(18.0, Math.min(480.0, prev.netDownMbps + (Math.random() - 0.48) * 22)).toFixed(1)
              )
            : 0;
          const nextUp = prev.wifiEnabled
            ? Number(
                Math.max(8.0, Math.min(180.0, prev.netUpMbps + (Math.random() - 0.48) * 9)).toFixed(1)
              )
            : 0;
          return {
            ...prev,
            cpuUsagePct: Number(
              Math.max(2.1, Math.min(24.0, prev.cpuUsagePct + (Math.random() - 0.5) * 1.4)).toFixed(1)
            ),
            netDownMbps: nextDown,
            netUpMbps: nextUp,
            netPeakDownMbps: Math.max(prev.netPeakDownMbps, nextDown),
            sessionDownGb: Number((prev.sessionDownGb + nextDown / 8000 / 8).toFixed(2)),
            netHistoryDown: [...prev.netHistoryDown.slice(-29), nextDown],
            netHistoryUp: [...prev.netHistoryUp.slice(-29), nextUp],
          };
        });
      }
    }, 1000);

    return () => window.clearInterval(interval);
  }, [isPlaying, currentTrack.durationSec, preferences.featureFlags.nowPlaying, liveMediaTrack]);

  const clearAutoHudTimer = () => {
    if (hudTimeoutRef.current !== null) {
      window.clearTimeout(hudTimeoutRef.current);
      hudTimeoutRef.current = null;
    }
  };

  const triggerSystemHud = (kind: 'volume' | 'brightness' | 'battery' | 'download') => {
    if (
      (kind === 'volume' || kind === 'brightness') &&
      !preferences.featureFlags.systemHuds
    ) {
      showTransientToast('System HUDs are currently disabled in Settings');
      return;
    }
    if (kind === 'battery' && !preferences.featureFlags.chargingEtaHud) {
      showTransientToast('Charging ETA HUD is disabled in Settings');
      return;
    }
    clearAutoHudTimer();
    setIsExpanded(false);
    setIsVoiceAgentOpen(false);
    setTransientHud(kind);
    playTactilePop('notification');
    hudTimeoutRef.current = window.setTimeout(() => {
      setTransientHud((curr) => (curr === kind ? 'none' : curr));
    }, 3400);
  };

  const triggerIncomingCall = () => {
    clearAutoHudTimer();
    if (transientHud === 'call') {
      setTransientHud('none');
      setCallSession(null);
      return;
    }
    setIsExpanded(false);
    setIsVoiceAgentOpen(false);
    setCallSession({
      callerName: 'Elena Rostova',
      appSource: 'Microsoft Teams',
      avatarUrl: CALLER_AVATAR_URL,
      isAccepted: false,
      isMuted: false,
      elapsedSec: 0,
    });
    setTransientHud('call');
    playTactilePop('notification');
  };

  const triggerAgentApproval = () => {
    if (!preferences.featureFlags.codingAgents) {
      showTransientToast('Coding Assistant Pipe is disabled in Settings');
      return;
    }
    clearAutoHudTimer();
    if (transientHud === 'agent') {
      setTransientHud('none');
      setAgentRequest(null);
      return;
    }
    setIsExpanded(false);
    setIsVoiceAgentOpen(false);
    const nextPrompt =
      DEMO_AGENT_PROMPTS[agentPromptCursorRef.current % DEMO_AGENT_PROMPTS.length];
    agentPromptCursorRef.current += 1;
    setAgentRequest(nextPrompt);
    setTransientHud('agent');
    playTactilePop('notification');
  };

  const handleDownloadWinUIZip = () => {
    const zipBytes = createZipArchive([
      ...WINUI_NATIVE_FILES.map((f) => ({ path: f.path, content: f.content })),
    ]);
    const blob = new Blob([zipBytes], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'Pill-WinUI3-NativeAOT.zip';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    playTactilePop('confirm');
    showTransientToast('Downloaded Pill-WinUI3-NativeAOT.zip (Complete C# WinUI 3 + v3 Delta)');
  };

  useEffect(() => {
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      import('@tauri-apps/api/core').then(({ invoke }) => {
        invoke('fe_log', {
          msg: `APP_STATE: isExpanded=${isExpanded}, anchor=${preferences.anchorPosition}, stealth=${preferences.stealthAutoHide}, theme=${preferences.themeId}, shape=${preferences.shapeStyle}`,
        }).catch(() => {});
      });
    }
  }, [isExpanded, preferences.anchorPosition, preferences.stealthAutoHide, preferences.themeId, preferences.shapeStyle]);

  // Two-window routing support for Tauri & Web Preview
  const [isSettingsWindow, setIsSettingsWindow] = useState(() => {
    if (typeof window === 'undefined') return false;
    return (
      (window as any).__IS_SETTINGS_WINDOW__ === true ||
      window.location.search.includes('settings') ||
      window.location.hash.includes('settings')
    );
  });
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);

  const isExpandedRef = useRef(isExpanded);
  isExpandedRef.current = isExpanded;
  const isVoiceAgentOpenRef = useRef(isVoiceAgentOpen);
  isVoiceAgentOpenRef.current = isVoiceAgentOpen;

  // Tauri hardware bridge integration
  useEffect(() => {
    const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    if (isTauri) {
      import('@tauri-apps/api/webviewWindow').then(({ getCurrentWebviewWindow }) => {
        try {
          const current = getCurrentWebviewWindow();
          if (current.label === 'settings-window') {
            setIsSettingsWindow(true);
          }
        } catch {}
      });
    }
    if (!isTauri) return;

    let unlistenList: Array<() => void> = [];
    (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        const { invoke } = await import('@tauri-apps/api/core');

        // Alt+L: Toggle Island expand/collapse (Full Pill Studio)
        const u1 = await listen('pill://hotkey-toggle-pill', () => {
          setStealthRevealedByShortcut(true);
          setIsExpanded((prev) => !prev);
        });
        unlistenList.push(u1);

        // Alt+K: Reveal compact pill from top (2nd method to open without expanding full studio)
        const uAltK = await listen('pill://hotkey-reveal-compact', () => {
          setIsExpanded(false);
          setStealthRevealedByShortcut((prev) => !prev);
          playTactilePop('tab');
        });
        unlistenList.push(uAltK);

        // Alt+V: Summon Astra Voice Orb
        const u2 = await listen('pill://hotkey-summon-astra', () => {
          summonAstraInPill();
        });
        unlistenList.push(u2);

        // Bezel hover: drop the smaller compact pill (then click to expand full studio)
        const u3 = await listen('pill://top-edge-hover', () => {
          setStealthRevealedByShortcut(true);
        });
        unlistenList.push(u3);

        // Global outside click: collapse expanded pill & dismiss stealth reveal immediately
        const uOutside = await listen('pill://outside-click', () => {
          if (collapseTimerRef.current !== null) {
            window.clearTimeout(collapseTimerRef.current);
            collapseTimerRef.current = null;
          }
          setIsExpanded((expanded) => {
            if (expanded) {
              playTactilePop('collapse');
            }
            return false;
          });
          setIsVoiceAgentOpen(false);
          setStealthRevealedByShortcut(false);
        });
        unlistenList.push(uOutside);

        // Cursor left pill boundary: collapse & hide after 450ms tolerance buffer
        const uCursorLeft = await listen('pill://cursor-left-pill', () => {
          if (collapseTimerRef.current !== null) window.clearTimeout(collapseTimerRef.current);
          collapseTimerRef.current = window.setTimeout(() => {
            collapseTimerRef.current = null;
            setIsExpanded((expanded) => {
              if (expanded) {
                playTactilePop('collapse');
              }
              return false;
            });
            setStealthRevealedByShortcut(false);
          }, 450);
        });
        unlistenList.push(uCursorLeft);

        // Cursor re-entered pill: cancel pending collapse & keep revealed
        const uCursorEntered = await listen('pill://cursor-entered-pill', () => {
          if (collapseTimerRef.current !== null) {
            window.clearTimeout(collapseTimerRef.current);
            collapseTimerRef.current = null;
          }
        });
        unlistenList.push(uCursorEntered);

        // Cross-window preferences sync broadcast
        const uPrefs = await listen<string>('pill://preferences-updated', (event) => {
          try {
            const parsed = JSON.parse(event.payload) as Partial<PillPreferences>;
            setPreferences((prev) => ({ ...prev, ...parsed }));
            if (parsed.anchorPosition) {
              invoke('reposition_pill_window', { anchor: parsed.anchorPosition }).catch(() => {});
            }
          } catch {}
        });
        unlistenList.push(uPrefs);

        // Clipboard Item Added
        const u4 = await listen<any>('pill://clipboard-item-added', (event) => {
          if (event.payload) {
            const raw = event.payload;
            const meta = classifyClipboardPayload(raw.text || '', raw.category);
            setClipboardItems((prev) => {
              const isDupe = prev[0] && (
                raw.category === 'image'
                  ? (raw.preview_image_data_url && prev[0].previewImageUrl === raw.preview_image_data_url)
                  : (prev[0].text === raw.text)
              );
              if (isDupe) return prev;
              const cat = raw.category || meta.category || 'text';
              return [
                {
                  id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                  text: raw.text || (raw.category === 'image' ? 'Captured Image Snip' : ''),
                  source: raw.source || 'Windows Clipboard',
                  copiedAt: 'Just now',
                  pinned: false,
                  category: cat,
                  badgeCode: raw.badge_code || meta.badgeCode || (raw.category === 'image' ? 'IMG' : 'TXT'),
                  fileSizeLabel: raw.file_size_label || `${raw.text?.length || 0} B`,
                  previewImageUrl: raw.preview_image_data_url || raw.previewImageUrl,
                  accentHex: meta.accentHex,
                },
                ...prev,
              ];
            });
          }
        });
        unlistenList.push(u4);

        // Fetch initial clipboard snapshot from host OS
        invoke<any>('read_system_clipboard').then((item) => {
          if (item && (item.text || item.preview_image_data_url)) {
            const meta = classifyClipboardPayload(item.text || '', item.category);
            setClipboardItems((prev) => {
              const isDupe = prev.some((c) => (
                item.category === 'image'
                  ? (item.preview_image_data_url && c.previewImageUrl === item.preview_image_data_url)
                  : (c.text === item.text)
              ));
              if (isDupe) return prev;
              const cat = item.category || meta.category || 'text';
              return [
                {
                  id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                  text: item.text || (item.category === 'image' ? 'Captured Image Snip' : ''),
                  source: item.source || 'Windows Clipboard',
                  copiedAt: 'Just now',
                  pinned: false,
                  category: cat,
                  badgeCode: item.badge_code || meta.badgeCode || (item.category === 'image' ? 'IMG' : 'TXT'),
                  fileSizeLabel: item.file_size_label || `${item.text?.length || 0} B`,
                  previewImageUrl: item.preview_image_data_url,
                  accentHex: meta.accentHex,
                },
                ...prev,
              ];
            });
          }
        }).catch(() => {});

        // Privacy cloak sync
        await invoke('apply_privacy_cloak', {
          privacyMaskEnabled: preferences.privacyMaskEnabled,
          publicPassthroughHud: preferences.privacyPublicPassthroughHud,
          isCollapsedPublicHudOnly: !isExpanded && !isVoiceAgentOpen,
        }).catch(() => {});
      } catch {}
    })();

    return () => {
      unlistenList.forEach((un) => un());
    };
  }, [summonAstraInPill]);

  // Re-evaluate and apply OS privacy cloak reactively whenever privacy mask, public HUD, or pill expansion states change
  useEffect(() => {
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      import('@tauri-apps/api/core').then(({ invoke }) => {
        invoke('apply_privacy_cloak', {
          privacyMaskEnabled: preferences.privacyMaskEnabled,
          privacy_mask_enabled: preferences.privacyMaskEnabled,
          publicPassthroughHud: preferences.privacyPublicPassthroughHud,
          public_passthrough_hud: preferences.privacyPublicPassthroughHud,
          isCollapsedPublicHudOnly: !isExpanded && !isVoiceAgentOpen,
          is_collapsed_public_hud_only: !isExpanded && !isVoiceAgentOpen,
        }).catch(() => {});
      }).catch(() => {});
    }
  }, [
    preferences.privacyMaskEnabled,
    preferences.privacyPublicPassthroughHud,
    isExpanded,
    isVoiceAgentOpen,
  ]);

  // Standalone Settings Window Mode
  if (isSettingsWindow || isSettingsModalOpen) {
    return (
      <div className="w-full h-full min-h-screen bg-[#090b10] text-slate-100 flex flex-col overflow-hidden select-none">
        <ErrorBoundary fallbackTitle="Settings Error" onReset={() => updatePreferences({ ...DEFAULT_PREFERENCES })}>
          <FullSettingsView
            preferences={preferences}
            onUpdatePreferences={updatePreferences}
            onBackToSimulator={() => {
              if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
                import('@tauri-apps/api/core').then(({ invoke }) => {
                  invoke('close_settings_window').catch(() => {});
                });
              } else {
                setIsSettingsModalOpen(false);
              }
            }}
          />
        </ErrorBoundary>
      </div>
    );
  }

  // Production Main Pill Window Mode (Transparent Top-Center Overlay)
  return (
    <div
      onClick={() => {
        if (isVoiceAgentOpen) {
          setIsVoiceAgentOpen(false);
          playTactilePop('collapse');
          window.setTimeout(() => playTactilePop('collapse', preferences.soundProfile), 130);
        } else if (isExpanded) {
          setIsExpanded(false);
          setStealthRevealedByShortcut(false);
          playTactilePop('collapse');
        } else if (stealthRevealedByShortcut) {
          setStealthRevealedByShortcut(false);
          playTactilePop('collapse');
        }
      }}
      className={`relative w-screen h-screen flex flex-col ${
        preferences.anchorPosition === 'bottom_taskbar' ? 'justify-end pb-3' : 'justify-start pt-0'
      } items-center pointer-events-none select-none overflow-hidden bg-transparent border-0 outline-none shadow-none`}
    >
      <PillCapsule
        isExpanded={isExpanded}
        onExpand={(tab) => {
          clearAutoHudTimer();
          setTransientHud('none');
          setIsVoiceAgentOpen(false);
          if (collapseTimerRef.current !== null) {
            window.clearTimeout(collapseTimerRef.current);
            collapseTimerRef.current = null;
          }
          if (tab) {
            setIsLauncherOpen(false);
            if (isTabEnabledInPrefs(tab, preferences)) {
              setActiveTab(tab);
            }
          }
          setIsExpanded(true);
        }}
        onCollapse={() => {
          if (collapseTimerRef.current !== null) {
            window.clearTimeout(collapseTimerRef.current);
            collapseTimerRef.current = null;
          }
          if (!isExpandedRef.current && !isVoiceAgentOpenRef.current) return;
          setIsExpanded(false);
          setStealthRevealedByShortcut(false);
          playTactilePop('collapse');
        }}
        activeTab={activeTab}
        onSelectTab={(tab) => setActiveTab(tab)}
        isLauncherOpen={isLauncherOpen}
        onToggleLauncher={() => setIsLauncherOpen((v) => !v)}
        onOpenFullSettings={() => {
          if (collapseTimerRef.current !== null) {
            window.clearTimeout(collapseTimerRef.current);
            collapseTimerRef.current = null;
          }
          setIsExpanded(false);
          setStealthRevealedByShortcut(false);
          playTactilePop('collapse');
          if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
            import('@tauri-apps/api/core').then(({ invoke }) => {
              invoke('open_settings_window').catch(() => {
                setIsSettingsModalOpen(true);
              });
            }).catch(() => {
              setIsSettingsModalOpen(true);
            });
          } else {
            setIsSettingsModalOpen(true);
          }
        }}
        isAstraOpen={isVoiceAgentOpen}
        onOpenVoiceAgent={summonAstraInPill}
        onCloseVoiceAgent={() => {
          playTactilePop('collapse');
          window.setTimeout(() => playTactilePop('collapse', preferences.soundProfile), 130);
          setIsVoiceAgentOpen(false);
        }}
        onExecuteAgentActions={executeVoiceAgentActions}
        currentTrack={currentTrack}
        isPlaying={isPlaying}
        hasLiveMedia={Boolean(liveMediaTrack)}
        trackProgressSec={trackProgressSec}
        onTogglePlay={() => {
          setIsPlaying((v) => {
            const next = !v;
            if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
              import('@tauri-apps/api/core').then(({ invoke }) => {
                invoke('media_control_action', {
                  action: 'play_pause',
                  seekSec: null,
                  seek_sec: null,
                }).catch(() => {});
              }).catch(() => {});
            }
            return next;
          });
        }}
        onPrevTrack={() => {
          setTrackProgressSec(0);
          if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
            import('@tauri-apps/api/core').then(({ invoke }) => {
              invoke('media_control_action', {
                action: 'previous',
                seekSec: null,
                seek_sec: null,
              }).catch(() => {});
            }).catch(() => {});
          } else {
            setTrackIndex((idx) => (idx - 1 + DEMO_TRACKS.length) % DEMO_TRACKS.length);
          }
        }}
        onNextTrack={() => {
          setTrackProgressSec(0);
          if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
            import('@tauri-apps/api/core').then(({ invoke }) => {
              invoke('media_control_action', {
                action: 'next',
                seekSec: null,
                seek_sec: null,
              }).catch(() => {});
            }).catch(() => {});
          } else {
            setTrackIndex((idx) => (idx + 1) % DEMO_TRACKS.length);
          }
        }}
        onSeekTrack={(sec) => {
          setTrackProgressSec(sec);
          if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
            import('@tauri-apps/api/core').then(({ invoke }) => {
              invoke('media_control_action', {
                action: 'seek',
                seekSec: sec,
                seek_sec: sec,
              }).catch(() => {});
            }).catch(() => {});
          }
        }}
        audioDevice={audioDevice}
        onChangeAudioDevice={(dev) => {
          setAudioDevice(dev);
          showTransientToast(`Audio routed to ${dev}`);
        }}
        timerRemainingSec={timerRemainingSec}
        timerTotalSec={timerTotalSec}
        onStartTimer={(seconds) => {
          setTimerTotalSec(seconds);
          setTimerRemainingSec(seconds);
        }}
        onCancelTimer={() => setTimerRemainingSec(null)}
        systemState={systemState}
        onUpdateSystemState={updateSystemState}
        transientHud={transientHud}
        volumeLevel={volumeLevel}
        onChangeVolume={handleChangeVolume}
        brightnessLevel={brightnessLevel}
        onChangeBrightness={handleChangeBrightness}
        callSession={callSession}
        onAcceptCall={() => {
          setCallSession((prev) => (prev ? { ...prev, isAccepted: true } : null));
          playTactilePop('confirm');
        }}
        onToggleCallMute={() => {
          setCallSession((prev) =>
            prev ? { ...prev, isMuted: !prev.isMuted } : null
          );
        }}
        onEndCall={() => {
          setCallSession(null);
          setTransientHud('none');
          playTactilePop('collapse');
        }}
        agentRequest={agentRequest}
        onResolveAgentRequest={(approved) => {
          const agentName = agentRequest?.agentName ?? 'Agent';
          setAgentRequest(null);
          setTransientHud('none');
          playTactilePop(approved ? 'confirm' : 'collapse');
          showTransientToast(
            approved
              ? `Allowed ${agentName} command via local pipe`
              : `Denied ${agentName} command`
          );
        }}
        keepAwake={keepAwake}
        onToggleKeepAwake={handleToggleKeepAwake}
        micMuted={micMuted}
        onToggleMicMuted={handleToggleMicMuted}
        nightLight={nightLight}
        onToggleNightLight={handleToggleNightLight}
        onTriggerQuickActionToast={showTransientToast}
        trayFiles={trayFiles}
        onAddTrayFiles={(incoming) =>
          setTrayFiles((prev) => [...incoming, ...prev].slice(0, 18))
        }
        onTogglePinTrayFile={(id) =>
          setTrayFiles((prev) =>
            prev.map((f) => (f.id === id ? { ...f, pinned: !f.pinned } : f))
          )
        }
        onRemoveTrayFile={(id) =>
          setTrayFiles((prev) => prev.filter((f) => f.id !== id))
        }
        onClearUnpinnedTray={() =>
          setTrayFiles((prev) => prev.filter((f) => f.pinned))
        }
        onRestoreSampleTray={() => setTrayFiles(INITIAL_TRAY_FILES)}
        clipboardItems={clipboardItems}
        onAddClipboardItem={(item) =>
          setClipboardItems((prev) =>
            [
              {
                ...item,
                id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                copiedAt: 'Just now',
                pinned: false,
              },
              ...prev,
            ].slice(0, 30)
          )
        }
        onTogglePinClip={(id) =>
          setClipboardItems((prev) =>
            prev.map((c) => (c.id === id ? { ...c, pinned: !c.pinned } : c))
          )
        }
        onRemoveClipboardItem={(id) =>
          setClipboardItems((prev) => prev.filter((c) => c.id !== id))
        }
        onClearUnpinnedClips={() =>
          setClipboardItems((prev) => prev.filter((c) => c.pinned))
        }
        noteContent={noteContent}
        onChangeNoteContent={setNoteContent}
        reminders={reminders}
        onToggleReminder={(id) =>
          setReminders((prev) =>
            prev.map((r) => (r.id === id ? { ...r, completed: !r.completed } : r))
          )
        }
        onAddReminder={(title) =>
          setReminders((prev) => [
            {
              id: `rem-${Date.now()}`,
              title,
              dueTime: 'Today',
              completed: false,
            },
            ...prev,
          ])
        }
        preferences={preferences}
        onUpdatePreferences={updatePreferences}
        stealthRevealedByShortcut={stealthRevealedByShortcut}
      />

      {/* Transient Status Toast */}
      {statusBanner && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-24 left-1/2 -translate-x-1/2 z-40 px-3.5 py-1.5 rounded-full bg-slate-900/90 border border-white/15 text-xs text-slate-100 shadow-lg pointer-events-none"
        >
          {statusBanner}
        </div>
      )}

      {/* Zero-UI Wake-Word Listener ("Astra" / "Astram" / "అస్త్రం") */}
      <AstraWakeWordDaemon
        isAstraOpen={isVoiceAgentOpen}
        aiEnabled={preferences.aiEnabled}
        wakeWordEnabled={preferences.astraWakeWordEnabled}
        onSummonAstra={summonAstraInPill}
      />
    </div>
  );
}
