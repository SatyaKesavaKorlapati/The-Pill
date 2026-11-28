import { mockIPC, clearMocks } from '@tauri-apps/api/mocks';
import {
  ClipboardRecord,
  MediaTrackPayload,
  SystemTelemetryPayload,
  WifiNetworkDto,
  BluetoothDeviceDto,
} from '../types/preferences';

if (typeof window === 'undefined') {
  (globalThis as any).window = globalThis;
}

export interface AppAudioSessionPayload {
  pid: number;
  name: string;
  volume: number;
  muted: boolean;
}

export interface AudioEndpointPayload {
  id: string;
  name: string;
  is_default: boolean;
}

export interface MockIpcState {
  wifiEnabled: boolean;
  wifiSsid: string;
  wifiNetworks: WifiNetworkDto[];
  bluetoothEnabled: boolean;
  bluetoothDevices: BluetoothDeviceDto[];
  airplaneMode: boolean;
  energySaver: boolean;
  liveCaptions: boolean;
  nightLightEnabled: boolean;
  hotspotEnabled: boolean;
  nearbyShareMode: 'off' | 'my_devices' | 'everyone';
  projectMode: 'pc_only' | 'duplicate' | 'extend' | 'second_only';
  dndEnabled: boolean;
  spatialAudioMode: 'off' | 'windows_sonic' | 'dolby_atmos' | 'dts_x';
  micMuted: boolean;
  keepAwake: boolean;
  masterVolume: number;
  displayBrightness: number;
  privacyMaskEnabled: boolean;
  publicPassthroughHud: boolean;
  isCollapsedPublicHudOnly: boolean;
  currentAffinity: number; // 0x00 = WDA_NONE, 0x11 = WDA_EXCLUDEFROMCAPTURE
  mediaTrack: MediaTrackPayload | null;
  dpapiKey: string | null;
  isRecordingAudio: boolean;
  audioEndpoints: AudioEndpointPayload[];
  appSessions: AppAudioSessionPayload[];
  accessibilitySettings: {
    mono_audio: boolean;
    sticky_keys: boolean;
    color_filter: boolean;
    [key: string]: boolean;
  };
  invocations: Array<{ cmd: string; args: any }>;
  eventsEmitted: Array<{ event: string; payload: any }>;
  pillNativeRamMb: number;
  gpuUsagePct: number;
  gpuTempC: number;
  netDownMbps: number;
  netUpMbps: number;
  quitCalled: boolean;
}

export function createMockIpcState(overrides?: Partial<MockIpcState>): MockIpcState {
  return {
    wifiEnabled: true,
    wifiSsid: 'StudioNet_5G',
    wifiNetworks: [
      { ssid: 'StudioNet_5G', signal_bars: 4, freq_ghz: 5.2, is_secured: true },
      { ssid: 'Guest_Office', signal_bars: 3, freq_ghz: 2.4, is_secured: false },
    ],
    bluetoothEnabled: true,
    bluetoothDevices: [
      { name: 'Sony WH-1000XM5', id: 'bt_sony_01', is_connected: true },
      { name: 'Logitech MX Master 3S', id: 'bt_logi_02', is_connected: true },
    ],
    airplaneMode: false,
    energySaver: false,
    liveCaptions: false,
    nightLightEnabled: false,
    hotspotEnabled: false,
    nearbyShareMode: 'off',
    projectMode: 'extend',
    dndEnabled: false,
    spatialAudioMode: 'off',
    micMuted: false,
    keepAwake: false,
    masterVolume: 0.7,
    displayBrightness: 80,
    privacyMaskEnabled: true,
    publicPassthroughHud: false,
    isCollapsedPublicHudOnly: false,
    currentAffinity: 0x11,
    mediaTrack: {
      title: 'Solstice Euphoria',
      artist: 'Celestial Echoes',
      album: 'Ambient Resonance',
      thumbnail_data_url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      duration_sec: 218.0,
      position_sec: 45.0,
      is_playing: true,
    },
    dpapiKey: null,
    isRecordingAudio: false,
    audioEndpoints: [
      { id: 'ep_speakers_01', name: 'Realtek High Definition Audio', is_default: true },
      { id: 'ep_headphones_02', name: 'Sony WH-1000XM5 Stereo', is_default: false },
    ],
    appSessions: [
      { pid: 1420, name: 'Spotify.exe', volume: 0.8, muted: false },
      { pid: 8812, name: 'chrome.exe', volume: 0.5, muted: false },
    ],
    accessibilitySettings: {
      mono_audio: false,
      sticky_keys: false,
      color_filter: false,
    },
    invocations: [],
    eventsEmitted: [],
    pillNativeRamMb: 14.8,
    gpuUsagePct: 18,
    gpuTempC: 52,
    netDownMbps: 40.0,
    netUpMbps: 12.5,
    quitCalled: false,
    ...overrides,
  };
}

export interface MockBridgeController {
  state: MockIpcState;
  emit: (event: string, payload: any) => void;
  on: (event: string, callback: (event: { payload: any }) => void) => () => void;
  reset: () => void;
}

export function setupMockTauriBridge(initialState?: Partial<MockIpcState>): MockBridgeController {
  const state = createMockIpcState(initialState);
  const eventListeners: Record<string, Array<(event: { payload: any }) => void>> = {};

  const emit = (event: string, payload: any) => {
    state.eventsEmitted.push({ event, payload });
    const handlers = eventListeners[event] || [];
    for (const h of handlers) {
      try {
        h({ payload });
      } catch (err) {
        console.error('Error in mock event handler:', err);
      }
    }
  };

  const on = (event: string, callback: (event: { payload: any }) => void) => {
    if (!eventListeners[event]) {
      eventListeners[event] = [];
    }
    eventListeners[event].push(callback);
    return () => {
      eventListeners[event] = (eventListeners[event] || []).filter((h) => h !== callback);
    };
  };

  mockIPC((cmd: string, args: any) => {
    state.invocations.push({ cmd, args });

    switch (cmd) {
      // R1: Quit
      case 'quit_pill_app':
        state.quitCalled = true;
        return null;

      // R2: Quick Tiles
      case 'toggle_wifi_radio': {
        const next = args?.enable !== undefined ? Boolean(args.enable) : !state.wifiEnabled;
        state.wifiEnabled = next;
        if (next && state.airplaneMode) {
          state.airplaneMode = false;
        }
        return state.wifiEnabled;
      }
      case 'get_wifi_details': {
        return {
          ssid: state.wifiEnabled ? state.wifiSsid : '',
          rssi_dbm: state.wifiEnabled ? -55 : 0,
          link_mbps: state.wifiEnabled ? 866 : 0,
          is_enabled: state.wifiEnabled,
        };
      }
      case 'scan_wifi_networks': {
        return state.wifiEnabled ? state.wifiNetworks : [];
      }
      case 'connect_wifi_network': {
        if (args?.ssid) {
          state.wifiSsid = String(args.ssid);
        }
        return true;
      }
      case 'toggle_bluetooth_radio': {
        const next = args?.enable !== undefined ? Boolean(args.enable) : !state.bluetoothEnabled;
        state.bluetoothEnabled = next;
        return state.bluetoothEnabled;
      }
      case 'get_paired_bluetooth_devices': {
        return state.bluetoothEnabled ? state.bluetoothDevices : [];
      }
      case 'toggle_airplane_mode': {
        const next = args?.enable !== undefined ? Boolean(args.enable) : !state.airplaneMode;
        state.airplaneMode = next;
        if (next) {
          state.wifiEnabled = false;
          state.bluetoothEnabled = false;
        }
        return state.airplaneMode;
      }
      case 'toggle_energy_saver': {
        const next = args?.enable !== undefined ? Boolean(args.enable) : !state.energySaver;
        state.energySaver = next;
        return state.energySaver;
      }
      case 'toggle_live_captions': {
        const next = args?.enable !== undefined ? Boolean(args.enable) : !state.liveCaptions;
        state.liveCaptions = next;
        return state.liveCaptions;
      }
      case 'toggle_night_light': {
        state.nightLightEnabled = !state.nightLightEnabled;
        return state.nightLightEnabled;
      }
      case 'toggle_mobile_hotspot': {
        const next = args?.enable !== undefined ? Boolean(args.enable) : !state.hotspotEnabled;
        state.hotspotEnabled = next;
        return state.hotspotEnabled;
      }
      case 'get_nearby_sharing_mode': {
        return state.nearbyShareMode;
      }
      case 'set_nearby_sharing_mode': {
        const mode = args?.mode as 'off' | 'my_devices' | 'everyone';
        if (['off', 'my_devices', 'everyone'].includes(mode)) {
          state.nearbyShareMode = mode;
        }
        return null;
      }
      case 'trigger_cast_flyout': {
        return null;
      }
      case 'set_project_mode': {
        const mode = args?.mode as string;
        if (!['pc_only', 'duplicate', 'extend', 'second_only'].includes(mode)) {
          throw new Error(`Invalid project mode: ${mode}`);
        }
        state.projectMode = mode as any;
        return null;
      }
      case 'set_dnd_mode': {
        const next = args?.enable !== undefined ? Boolean(args.enable) : !state.dndEnabled;
        state.dndEnabled = next;
        return state.dndEnabled;
      }
      case 'set_spatial_audio_mode': {
        const mode = args?.mode as string;
        if (!['off', 'windows_sonic', 'dolby_atmos', 'dts_x'].includes(mode)) {
          throw new Error(`Invalid spatial audio mode: ${mode}`);
        }
        state.spatialAudioMode = mode as any;
        return null;
      }
      case 'toggle_mic_mute': {
        const next = args?.mute !== undefined ? Boolean(args.mute) : !state.micMuted;
        state.micMuted = next;
        return state.micMuted;
      }
      case 'set_keep_awake': {
        const next = args?.enable !== undefined ? Boolean(args.enable) : !state.keepAwake;
        state.keepAwake = next;
        return state.keepAwake;
      }
      case 'launch_screen_snip': {
        return null;
      }

      // R2 Submenus: Accessibility & Audio Mixer
      case 'set_accessibility_feature': {
        const feat = String(args?.feature);
        const en = Boolean(args?.enable);
        state.accessibilitySettings[feat] = en;
        return en;
      }
      case 'get_audio_endpoints': {
        return state.audioEndpoints;
      }
      case 'set_default_audio_endpoint': {
        const id = String(args?.id);
        state.audioEndpoints.forEach((ep) => {
          ep.is_default = ep.id === id;
        });
        return null;
      }
      case 'get_app_volume_sessions': {
        return state.appSessions;
      }
      case 'set_app_volume': {
        const pid = Number(args?.pid);
        const rawVol = Number(args?.volume ?? 0);
        const vol = Math.max(0, Math.min(1, rawVol));
        const sess = state.appSessions.find((s) => s.pid === pid);
        if (sess) {
          sess.volume = vol;
        }
        return null;
      }

      // R2 Sliders: Volume & Brightness
      case 'set_master_volume': {
        const val = Number(args?.level_0_to_1 ?? args?.level0To1 ?? 0);
        const clamped = Math.max(0, Math.min(1, val));
        state.masterVolume = clamped;
        return clamped;
      }
      case 'get_display_brightness': {
        return state.displayBrightness;
      }
      case 'set_display_brightness': {
        const b = Math.max(0, Math.min(100, Math.round(Number(args?.level_pct ?? 0))));
        state.displayBrightness = b;
        return null;
      }

      // R3: Telemetry
      case 'get_system_telemetry': {
        return {
          battery_pct: 85,
          is_charging: true,
          battery_state: 'Charging',
          pd_watts: 65,
          cpu_usage_pct: 14.5,
          ram_used_gb: 12.1,
          ram_total_gb: 32.0,
          master_volume: state.masterVolume,
          night_light_enabled: state.nightLightEnabled,
        };
      }
      case 'run_network_speed_test': {
        return {
          down_mbps: 245.5,
          download_mbps: 245.5,
          up_mbps: 88.2,
          upload_mbps: 88.2,
          ping_ms: 18.0,
          jitter_ms: 2.1,
        };
      }

      // R4: Privacy Cloak
      case 'apply_privacy_cloak': {
        state.privacyMaskEnabled = Boolean(args?.privacyMaskEnabled ?? args?.privacy_mask_enabled);
        state.publicPassthroughHud = Boolean(args?.publicPassthroughHud ?? args?.public_passthrough_hud);
        state.isCollapsedPublicHudOnly = Boolean(args?.isCollapsedPublicHudOnly ?? args?.is_collapsed_public_hud_only);
        const shouldCloak = state.privacyMaskEnabled && !(state.publicPassthroughHud && state.isCollapsedPublicHudOnly);
        state.currentAffinity = shouldCloak ? 0x11 : 0x00;
        return shouldCloak;
      }

      // R4: GSMTC Media
      case 'get_current_media_track': {
        return state.mediaTrack;
      }
      case 'media_control_action': {
        const act = String(args?.action);
        if (state.mediaTrack) {
          if (act === 'play_pause') {
            state.mediaTrack.is_playing = !state.mediaTrack.is_playing;
          } else if (act === 'next') {
            state.mediaTrack.title = 'Next Track';
            state.mediaTrack.position_sec = 0;
          } else if (act === 'previous') {
            state.mediaTrack.position_sec = 0;
          } else if (act === 'seek') {
            const pos = Number(args?.seek_sec ?? args?.seekSec ?? 0);
            state.mediaTrack.position_sec = Math.max(0, Math.min(state.mediaTrack.duration_sec, pos));
          }
        }
        return null;
      }

      // R5: DPAPI Vault
      case 'save_custom_api_key': {
        const key = String(args?.plain_api_key ?? args?.key ?? '').trim();
        state.dpapiKey = key.length > 0 ? key : null;
        return true;
      }
      case 'load_custom_api_key': {
        return state.dpapiKey;
      }
      case 'has_custom_api_key': {
        return state.dpapiKey !== null;
      }
      case 'clear_custom_api_key': {
        state.dpapiKey = null;
        return false;
      }

      // R5: WASAPI Audio Loopback
      case 'start_audio_capture': {
        state.isRecordingAudio = true;
        return true;
      }
      case 'stop_audio_capture': {
        state.isRecordingAudio = false;
        // Synthesize valid base64 44-byte WAV header (PCM 16-bit stereo 48000Hz)
        const header = new Uint8Array(44);
        const dv = new DataView(header.buffer);
        // "RIFF"
        dv.setUint8(0, 0x52); dv.setUint8(1, 0x49); dv.setUint8(2, 0x46); dv.setUint8(3, 0x46);
        dv.setUint32(4, 36, true); // chunkSize = 36 + dataSize (0)
        // "WAVE"
        dv.setUint8(8, 0x57); dv.setUint8(9, 0x41); dv.setUint8(10, 0x56); dv.setUint8(11, 0x45);
        // "fmt "
        dv.setUint8(12, 0x66); dv.setUint8(13, 0x6d); dv.setUint8(14, 0x74); dv.setUint8(15, 0x20);
        dv.setUint32(16, 16, true); // subchunk1Size = 16 for PCM
        dv.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
        dv.setUint16(22, 2, true); // NumChannels = 2 (stereo)
        dv.setUint32(24, 48000, true); // SampleRate = 48000
        dv.setUint32(28, 48000 * 2 * 2, true); // ByteRate = 192000
        dv.setUint16(32, 4, true); // BlockAlign = 4
        dv.setUint16(34, 16, true); // BitsPerSample = 16
        // "data"
        dv.setUint8(36, 0x64); dv.setUint8(37, 0x61); dv.setUint8(38, 0x74); dv.setUint8(39, 0x61);
        dv.setUint32(40, 0, true); // subchunk2Size = 0
        return Buffer.from(header).toString('base64');
      }

      // Event plugin fallback for listen
      case 'plugin:event|listen': {
        const evName = args?.event;
        const handlerId = args?.handler;
        if (evName && handlerId !== undefined) {
          if (!eventListeners[evName]) {
            eventListeners[evName] = [];
          }
          const bridgeHandler = (e: { payload: any }) => {
            if ((window as any).__TAURI_INTERNALS__?.plugins?.event?.notify) {
              (window as any).__TAURI_INTERNALS__.plugins.event.notify(handlerId, e);
            }
          };
          eventListeners[evName].push(bridgeHandler);
        }
        return 1;
      }
      case 'plugin:event|unlisten': {
        return null;
      }

      default:
        return null;
    }
  });

  return {
    state,
    emit,
    on,
    reset: () => {
      clearMocks();
    },
  };
}

export const installMockTauriBridge = setupMockTauriBridge;
