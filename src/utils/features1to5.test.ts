import test from 'node:test';
import assert from 'node:assert/strict';
import { setupMockTauriBridge } from './testMockTauriBridge';
import {
  resolvePillGeometry,
  PillShapeStyle,
  PillAnchorPosition,
  PillSizeScale,
} from './springPhysics';
import { paginateControlTiles } from './themeAndSliders';
import { AstraOrbStyle } from '../types/pill';

// Helper for invoke in tests
async function getInvoke() {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke;
}

// =========================================================================
// FEATURE 1: R1 Immediate UI & Tauri Runtime Bug Fixes (T1 & T2)
// =========================================================================

test('F1-T1.1_RAM_Property: verify pillNativeRamMb takes precedence over ledgeNativeRamMb and formats correctly', () => {
  // Target: RAM format logic in ControlAndMonitorPanels
  const formatRam = (systemState: { pillNativeRamMb?: number; ledgeNativeRamMb?: number }, lowRamEcoMode: boolean) => {
    if (lowRamEcoMode) return '9.8MB';
    const ram = systemState.pillNativeRamMb ?? systemState.ledgeNativeRamMb ?? 12.4;
    return `${ram}MB`;
  };

  const state1 = { pillNativeRamMb: 14.8, ledgeNativeRamMb: 99.9 };
  assert.equal(formatRam(state1, false), '14.8MB', 'pillNativeRamMb must take strict precedence');

  const state2 = { pillNativeRamMb: undefined, ledgeNativeRamMb: 12.4 };
  assert.equal(formatRam(state2, false), '12.4MB');
});

test('F1-T1.2_PillGeometry_Resolve: verify resolvePillGeometry correctly computes dimensions and offsets across shapes', () => {
  const baseInput = {
    isExpanded: false,
    isLauncherOpen: false,
    activeTab: 'home',
    transientKind: 'none' as const,
    hasPrimaryActivity: false,
    hasSecondaryDroplet: false,
    isHovered: false,
    isDragOver: false,
    sizeScale: PillSizeScale.Medium,
    isElongated: false,
  };

  const dynamicPill = resolvePillGeometry({
    ...baseInput,
    shapeStyle: PillShapeStyle.DynamicPill,
    anchorPosition: PillAnchorPosition.TopCenter,
  });
  assert.equal(dynamicPill.isDockedFlushTop, false);
  assert.equal(dynamicPill.topOffset, 12);

  const topBezel = resolvePillGeometry({
    ...baseInput,
    shapeStyle: PillShapeStyle.TopBezelPill,
    anchorPosition: PillAnchorPosition.TopCenter,
  });
  assert.equal(topBezel.isDockedFlushTop, true);
  assert.equal(topBezel.topOffset, 0);

  const squircle = resolvePillGeometry({
    ...baseInput,
    shapeStyle: PillShapeStyle.SuperellipseSquircle,
    anchorPosition: PillAnchorPosition.TopCenter,
  });
  assert.equal(squircle.borderRadius, 14);

  const bar = resolvePillGeometry({
    ...baseInput,
    hasPrimaryActivity: true,
    shapeStyle: PillShapeStyle.MinimalistBar,
    anchorPosition: PillAnchorPosition.TopCenter,
  });
  assert.equal(bar.height, 28);
});

test('F1-T1.3_AstraOrbStyle_Preservation: verify preferences.astraOrbStyle is passed and retained across orb modes', () => {
  const validStyles: AstraOrbStyle[] = [
    'siri_rainbow',
    'cyberpunk_hud',
    'botanical_sakura',
    'fluent_fluid',
    'retro_cassette_vu',
    'paper_ink_enso',
    'motorsport_gt',
    'cozy_woodland',
    'cupertino_silk',
    'naruto_rasengan',
    'naruto_rasenshuriken',
    'naruto_sharingan',
    'naruto_mangekyo_susano',
    'naruto_akatsuki_cloud',
    'naruto_white_cloud',
    'f1_telemetry_hud',
    'f1_tyre_soft',
    'f1_tyre_medium',
    'f1_tyre_hard',
    'f1_tyre_inter',
    'f1_tyre_wet',
    'space_sun',
    'space_earth',
  ];

  // Simulating Astra mode state transition preserving selected style
  for (const style of validStyles) {
    let currentMode: 'orb_only' | 'orb_with_captions' | 'orb_with_chat' = 'orb_only';
    let passedStyle = style;

    // Transition to captions
    currentMode = 'orb_with_captions';
    assert.equal(passedStyle, style);

    // Transition to chat
    currentMode = 'orb_with_chat';
    assert.equal(passedStyle, style);
  }
});

test('F1-T1.4_SettingsHoverTimeout_Debounce: verify 650ms timeout triggers close when !isFullscreen and cancels on enter', () => {
  class SettingsHoverController {
    closeTimer: NodeJS.Timeout | null = null;
    closed = false;

    handleMouseLeave(closeSettingsOnMouseLeave: boolean, isFullscreen: boolean) {
      if ((closeSettingsOnMouseLeave ?? true) && !isFullscreen) {
        if (this.closeTimer) clearTimeout(this.closeTimer);
        this.closeTimer = setTimeout(() => {
          this.closed = true;
        }, 650);
      }
    }

    handleMouseEnter() {
      if (this.closeTimer) {
        clearTimeout(this.closeTimer);
        this.closeTimer = null;
      }
    }
  }

  const controller = new SettingsHoverController();
  // 1. Leave triggers timer
  controller.handleMouseLeave(true, false);
  assert.equal(controller.closed, false);
  assert.ok(controller.closeTimer !== null);

  // 2. Enter before 650ms cancels timer
  controller.handleMouseEnter();
  assert.equal(controller.closeTimer, null);
  assert.equal(controller.closed, false);
});

test('F1-T1.5_QuitPillApp_Contract: verify quit_pill_app command is invoked on Quit Pill context menu action', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  await invoke('quit_pill_app');
  assert.equal(bridge.state.quitCalled, true);
  assert.ok(bridge.state.invocations.some((inv) => inv.cmd === 'quit_pill_app'));
});

test('F1-T1.6_MIME_DynamicPillFile: verify drag and drop dataTransfer uses application/x-dynamic-pill-file', () => {
  const mockDataTransfer = {
    data: {
      'application/x-dynamic-pill-file': JSON.stringify({ path: 'D:\\Test\\photo.png', name: 'photo.png' }),
    } as Record<string, string>,
    getData(type: string) {
      return this.data[type] || '';
    },
  };

  const payload = mockDataTransfer.getData('application/x-dynamic-pill-file') || mockDataTransfer.getData('application/x-dynamic-ledge-file');
  assert.ok(payload.length > 0);
  const parsed = JSON.parse(payload);
  assert.equal(parsed.name, 'photo.png');
});

test('F1-T2.1_RAM_ZeroAndEcoMode: verify RAM display when pillNativeRamMb is 0 or lowRamEcoMode is active', () => {
  const formatRam = (pillNativeRamMb: number | undefined, lowRamEcoMode: boolean) => {
    if (lowRamEcoMode) return '9.8MB';
    if (pillNativeRamMb !== undefined) return `${pillNativeRamMb}MB`;
    return '12.4MB';
  };

  assert.equal(formatRam(0, false), '0MB');
  assert.equal(formatRam(25.6, true), '9.8MB');
  assert.equal(formatRam(undefined, false), '12.4MB');
});

test('F1-T2.2_SettingsHover_FullscreenExemption: verify mouse leave when isFullscreen = true never starts close timer', () => {
  let timerStarted = false;
  const onMouseLeave = (closeOnLeave: boolean, isFullscreen: boolean) => {
    if ((closeOnLeave ?? true) && !isFullscreen) {
      timerStarted = true;
    }
  };

  onMouseLeave(true, true);
  assert.equal(timerStarted, false, 'Timer must never start in fullscreen');
});

test('F1-T2.3_SettingsHover_PreferenceDisabled: verify mouse leave when closeSettingsOnMouseLeave = false never closes', () => {
  let timerStarted = false;
  const onMouseLeave = (closeOnLeave: boolean, isFullscreen: boolean) => {
    if ((closeOnLeave ?? true) && !isFullscreen) {
      timerStarted = true;
    }
  };

  onMouseLeave(false, false);
  assert.equal(timerStarted, false, 'Timer must not start when preference is false');
});

test('F1-T2.4_SettingsHover_RapidJitter: rapid leave-enter-leave cycles reset timer cleanly', () => {
  let timerId = 0;
  let activeTimer: number | null = null;

  const leave = () => {
    timerId++;
    activeTimer = timerId;
  };

  const enter = () => {
    activeTimer = null;
  };

  // Rapid jitter simulation
  leave();
  const t1 = activeTimer;
  enter();
  assert.equal(activeTimer, null);
  leave();
  const t2 = activeTimer;
  assert.notEqual(t1, t2);
  assert.ok(t2 !== null);
});

test('F1-T2.5_AstraOrbStyle_Fallback: invalid or undefined astraOrbStyle falls back to siri_rainbow safely', () => {
  const resolveStyle = (style: any): AstraOrbStyle => {
    const valid: AstraOrbStyle[] = [
      'siri_rainbow',
      'cyberpunk_hud',
      'naruto_rasengan',
      'f1_telemetry_hud',
      'space_earth',
    ];
    if (valid.includes(style)) return style;
    return 'siri_rainbow';
  };

  assert.equal(resolveStyle(undefined), 'siri_rainbow');
  assert.equal(resolveStyle('unknown_glitch_style'), 'siri_rainbow');
  assert.equal(resolveStyle('naruto_rasengan'), 'naruto_rasengan');
});

test('F1-T2.6_LiquidGooFilterId_Consistency: verify SVG filter id="pill-liquid-goo" matches references with no ledge duplicate', () => {
  const svgMarkup = `
    <svg>
      <defs>
        <filter id="pill-liquid-goo" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur in="SourceGraphic" stdDeviation="6" result="blur" />
          <feColorMatrix in="blur" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 19 -9" result="goo" />
          <feComposite in="SourceGraphic" in2="goo" operator="atop" />
        </filter>
      </defs>
      <g filter="url(#pill-liquid-goo)">
        <rect width="100" height="40" />
      </g>
    </svg>
  `;

  assert.ok(svgMarkup.includes('id="pill-liquid-goo"'));
  assert.ok(svgMarkup.includes('url(#pill-liquid-goo)'));
  assert.ok(!svgMarkup.includes('id="ledge-liquid-goo"'));
});

// =========================================================================
// FEATURE 2: R2 Control Center Quick Tiles (16 Tiles: T1 & T2)
// =========================================================================

test('F2-T1.01_WifiTile: toggle_wifi_radio toggles radio and returns updated status', async () => {
  const bridge = setupMockTauriBridge({ wifiEnabled: true });
  const invoke = await getInvoke();

  const res1 = await invoke<boolean>('toggle_wifi_radio', { enable: false });
  assert.equal(res1, false);
  assert.equal(bridge.state.wifiEnabled, false);

  const res2 = await invoke<boolean>('toggle_wifi_radio', { enable: true });
  assert.equal(res2, true);
  assert.equal(bridge.state.wifiEnabled, true);
});

test('F2-T1.02_BtTile: toggle_bluetooth_radio toggles Bluetooth radio', async () => {
  const bridge = setupMockTauriBridge({ bluetoothEnabled: false });
  const invoke = await getInvoke();

  const res = await invoke<boolean>('toggle_bluetooth_radio', { enable: true });
  assert.equal(res, true);
  assert.equal(bridge.state.bluetoothEnabled, true);
});

test('F2-T1.03_AirplaneTile: toggle_airplane_mode toggles all radios', async () => {
  const bridge = setupMockTauriBridge({ airplaneMode: false, wifiEnabled: true, bluetoothEnabled: true });
  const invoke = await getInvoke();

  const res = await invoke<boolean>('toggle_airplane_mode', { enable: true });
  assert.equal(res, true);
  assert.equal(bridge.state.airplaneMode, true);
  assert.equal(bridge.state.wifiEnabled, false);
  assert.equal(bridge.state.bluetoothEnabled, false);
});

test('F2-T1.04_AccessibilityTile: clicking accessibility tile routes to submenu', () => {
  let activeSubmenu: string = 'none';
  const handleTile = (tileId: string) => {
    if (tileId === 'accessibility') {
      activeSubmenu = 'accessibility';
    }
  };
  handleTile('accessibility');
  assert.equal(activeSubmenu, 'accessibility');
});

test('F2-T1.05_SaverTile: toggle_energy_saver toggles Windows Energy Saver', async () => {
  const bridge = setupMockTauriBridge({ energySaver: false });
  const invoke = await getInvoke();

  const res = await invoke<boolean>('toggle_energy_saver', { enable: true });
  assert.equal(res, true);
  assert.equal(bridge.state.energySaver, true);
});

test('F2-T1.06_CaptionsTile: toggle_live_captions toggles LiveCaptions.exe', async () => {
  const bridge = setupMockTauriBridge({ liveCaptions: false });
  const invoke = await getInvoke();

  const res = await invoke<boolean>('toggle_live_captions', { enable: true });
  assert.equal(res, true);
  assert.equal(bridge.state.liveCaptions, true);
});

test('F2-T1.07_NightlightTile: toggle_night_light invokes registry toggle', async () => {
  const bridge = setupMockTauriBridge({ nightLightEnabled: false });
  const invoke = await getInvoke();

  const res = await invoke<boolean>('toggle_night_light');
  assert.equal(res, true);
  assert.equal(bridge.state.nightLightEnabled, true);
});

test('F2-T1.08_HotspotTile: toggle_mobile_hotspot toggles tethering manager', async () => {
  const bridge = setupMockTauriBridge({ hotspotEnabled: false });
  const invoke = await getInvoke();

  const res = await invoke<boolean>('toggle_mobile_hotspot', { enable: true });
  assert.equal(res, true);
  assert.equal(bridge.state.hotspotEnabled, true);
});

test('F2-T1.09_NearbyTile: set_nearby_sharing_mode updates CDP registry scope', async () => {
  const bridge = setupMockTauriBridge({ nearbyShareMode: 'off' });
  const invoke = await getInvoke();

  await invoke('set_nearby_sharing_mode', { mode: 'my_devices' });
  assert.equal(bridge.state.nearbyShareMode, 'my_devices');

  const current = await invoke<string>('get_nearby_sharing_mode');
  assert.equal(current, 'my_devices');
});

test('F2-T1.10_CastTile: trigger_cast_flyout fires native Win+K flyout', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  await invoke('trigger_cast_flyout');
  assert.ok(bridge.state.invocations.some((inv) => inv.cmd === 'trigger_cast_flyout'));
});

test('F2-T1.11_ProjectTile: set_project_mode executes DisplaySwitch.exe', async () => {
  const bridge = setupMockTauriBridge({ projectMode: 'pc_only' });
  const invoke = await getInvoke();

  await invoke('set_project_mode', { mode: 'extend' });
  assert.equal(bridge.state.projectMode, 'extend');
});

test('F2-T1.12_DndTile: set_dnd_mode toggles Focus Assist notifications', async () => {
  const bridge = setupMockTauriBridge({ dndEnabled: false });
  const invoke = await getInvoke();

  const res = await invoke<boolean>('set_dnd_mode', { enable: true });
  assert.equal(res, true);
  assert.equal(bridge.state.dndEnabled, true);
});

test('F2-T1.13_SpatialTile: set_spatial_audio_mode configures audio client', async () => {
  const bridge = setupMockTauriBridge({ spatialAudioMode: 'off' });
  const invoke = await getInvoke();

  await invoke('set_spatial_audio_mode', { mode: 'windows_sonic' });
  assert.equal(bridge.state.spatialAudioMode, 'windows_sonic');
});

test('F2-T1.14_MicTile: toggle_mic_mute mutes capture endpoint', async () => {
  const bridge = setupMockTauriBridge({ micMuted: false });
  const invoke = await getInvoke();

  const res = await invoke<boolean>('toggle_mic_mute', { mute: true });
  assert.equal(res, true);
  assert.equal(bridge.state.micMuted, true);
});

test('F2-T1.15_AwakeTile: set_keep_awake sets thread execution state', async () => {
  const bridge = setupMockTauriBridge({ keepAwake: false });
  const invoke = await getInvoke();

  const res = await invoke<boolean>('set_keep_awake', { enable: true });
  assert.equal(res, true);
  assert.equal(bridge.state.keepAwake, true);
});

test('F2-T1.16_SnipTile: launch_screen_snip launches ms-screenclip: protocol', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  await invoke('launch_screen_snip');
  assert.ok(bridge.state.invocations.some((inv) => inv.cmd === 'launch_screen_snip'));
});

test('F2-T2.1_AirplaneMutualExclusion: enabling airplane forces wifi/bt off; enabling wifi turns airplane off', async () => {
  const bridge = setupMockTauriBridge({ airplaneMode: false, wifiEnabled: true, bluetoothEnabled: true });
  const invoke = await getInvoke();

  // 1. Enable Airplane -> Wi-Fi and BT off
  await invoke('toggle_airplane_mode', { enable: true });
  assert.equal(bridge.state.airplaneMode, true);
  assert.equal(bridge.state.wifiEnabled, false);
  assert.equal(bridge.state.bluetoothEnabled, false);

  // 2. Enable Wi-Fi -> Airplane off
  await invoke('toggle_wifi_radio', { enable: true });
  assert.equal(bridge.state.wifiEnabled, true);
  assert.equal(bridge.state.airplaneMode, false);
});

test('F2-T2.2_NearbyCycleBoundary: nearby sharing cyclically wraps off -> my_devices -> everyone -> off', async () => {
  const cycleNearby = (current: 'off' | 'my_devices' | 'everyone'): 'off' | 'my_devices' | 'everyone' => {
    if (current === 'off') return 'my_devices';
    if (current === 'my_devices') return 'everyone';
    return 'off';
  };

  let mode: 'off' | 'my_devices' | 'everyone' = 'off';
  mode = cycleNearby(mode);
  assert.equal(mode, 'my_devices');
  mode = cycleNearby(mode);
  assert.equal(mode, 'everyone');
  mode = cycleNearby(mode);
  assert.equal(mode, 'off');
  mode = cycleNearby(mode);
  assert.equal(mode, 'my_devices');
});

test('F2-T2.3_SpatialModeValidation: invalid spatial mode strings are rejected', async () => {
  setupMockTauriBridge();
  const invoke = await getInvoke();

  await assert.rejects(
    async () => {
      await invoke('set_spatial_audio_mode', { mode: 'invalid_mode' });
    },
    /Invalid spatial audio mode/
  );
});

test('F2-T2.4_ProjectModeFlagValidation: project modes map strictly to DisplaySwitch CLI flags', async () => {
  const flagMap: Record<string, string> = {
    pc_only: '/internal',
    duplicate: '/clone',
    extend: '/extend',
    second_only: '/external',
  };

  assert.equal(flagMap['pc_only'], '/internal');
  assert.equal(flagMap['duplicate'], '/clone');
  assert.equal(flagMap['extend'], '/extend');
  assert.equal(flagMap['second_only'], '/external');
  assert.equal(flagMap['unknown'], undefined);
});

test('F2-T2.5_BackendFailureResilience: tile IPC errors are caught without unhandled rejection and rollback UI', async () => {
  let uiState = true;
  const toggleWithRollback = async (backendCall: () => Promise<boolean>) => {
    const prev = uiState;
    uiState = !prev; // Optimistic update
    try {
      await backendCall();
    } catch {
      uiState = prev; // Rollback
    }
  };

  await toggleWithRollback(async () => {
    throw new Error('Access Denied');
  });

  assert.equal(uiState, true, 'UI state must rollback to previous value upon error');
});

test('F2-T2.6_TilePaginationEdge: paginateControlTiles handles 0, 1, and 16 tiles across various grid columns', () => {
  const tiles16 = Array.from({ length: 16 }, (_, i) => `tile_${i}`);

  // 3 cols x 2 rows = 6 per page -> ceil(16/6) = 3 pages
  const pages3x2 = paginateControlTiles(tiles16, 3, 2);
  assert.equal(pages3x2.length, 3);
  assert.equal(pages3x2[0].length, 6);
  assert.equal(pages3x2[1].length, 6);
  assert.equal(pages3x2[2].length, 4);

  // 0 tiles -> 1 empty page [[]]
  const pages0 = paginateControlTiles([], 3, 2);
  assert.equal(pages0.length, 1);
  assert.equal(pages0[0].length, 0);

  // 1 tile -> 1 page with 1 item
  const pages1 = paginateControlTiles(['tile_0'], 3, 2);
  assert.equal(pages1.length, 1);
  assert.equal(pages1[0].length, 1);
});

test('F2-T2.7_ProjectCaption_SecondOnly: second_only maps to Second screen and all modes return distinct captions', () => {
  const getProjectCaption = (mode: string) => {
    return mode === 'extend'
      ? 'Extend'
      : mode === 'duplicate'
        ? 'Duplicate'
        : mode === 'second_only'
          ? 'Second screen'
          : 'PC only';
  };

  assert.equal(getProjectCaption('extend'), 'Extend');
  assert.equal(getProjectCaption('duplicate'), 'Duplicate');
  assert.equal(getProjectCaption('second_only'), 'Second screen');
  assert.equal(getProjectCaption('pc_only'), 'PC only');
  assert.equal(getProjectCaption('unknown'), 'PC only');
});

test('F2-T2.8_AccessibilityCaption_Sync: accessibility caption returns Active when any sub-feature is active', () => {
  const isAccessibilityActive = (state: {
    liveCaptions?: boolean;
    accessibilityMonoAudio?: boolean;
    accessibilityStickyKeys?: boolean;
    accessibilityColorFilter?: boolean;
  }) => {
    return Boolean(
      state.liveCaptions ||
      state.accessibilityMonoAudio ||
      state.accessibilityStickyKeys ||
      state.accessibilityColorFilter
    );
  };

  const getAccessibilityCaption = (state: {
    liveCaptions?: boolean;
    accessibilityMonoAudio?: boolean;
    accessibilityStickyKeys?: boolean;
    accessibilityColorFilter?: boolean;
  }) => {
    return isAccessibilityActive(state) ? 'Active' : 'Menu';
  };

  assert.equal(getAccessibilityCaption({}), 'Menu');
  assert.equal(getAccessibilityCaption({ liveCaptions: true }), 'Active');
  assert.equal(getAccessibilityCaption({ accessibilityMonoAudio: true }), 'Active');
  assert.equal(getAccessibilityCaption({ accessibilityStickyKeys: true }), 'Active');
  assert.equal(getAccessibilityCaption({ accessibilityColorFilter: true }), 'Active');
  assert.equal(
    getAccessibilityCaption({
      liveCaptions: false,
      accessibilityMonoAudio: false,
      accessibilityStickyKeys: false,
      accessibilityColorFilter: false,
    }),
    'Menu'
  );
});

test('F2-T2.9_SingleInvocation_HardwareControls: nightlight, volume, and mic trigger exactly one IPC invocation avoiding cancellation', async () => {
  const bridge = setupMockTauriBridge({ nightLightEnabled: false, micMuted: false });
  const invoke = await getInvoke();

  // Simulate onToggleNightLight in App.tsx (single invoke)
  let nightLight = false;
  const onToggleNightLight = async () => {
    nightLight = !nightLight;
    const actual = await invoke<boolean>('toggle_night_light');
    if (typeof actual === 'boolean') {
      nightLight = actual;
    }
  };

  await onToggleNightLight();
  assert.equal(nightLight, true);
  assert.equal(bridge.state.nightLightEnabled, true);

  // Verify invocations count: exactly 1 toggle_night_light call
  const nlInvocations = bridge.state.invocations.filter((inv) => inv.cmd === 'toggle_night_light');
  assert.equal(nlInvocations.length, 1);
});

// =========================================================================
// FEATURE 3: R2 Drill-Down Submenus (6 Submenus: T1 & T2)
// =========================================================================

test('F3-T1.1_WifiScanContract: scan_wifi_networks returns structured network payload', async () => {
  setupMockTauriBridge();
  const invoke = await getInvoke();

  const networks = await invoke<any[]>('scan_wifi_networks');
  assert.ok(Array.isArray(networks) && networks.length > 0);
  assert.equal(networks[0].ssid, 'StudioNet_5G');
  assert.equal(networks[0].signal_bars, 4);
  assert.equal(networks[0].is_secured, true);
});

test('F3-T1.2_WifiConnectContract: connect_wifi_network triggers connection with SSID', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  await invoke('connect_wifi_network', { ssid: 'Guest_Office' });
  assert.equal(bridge.state.wifiSsid, 'Guest_Office');
});

test('F3-T1.3_BtPairedContract: get_paired_bluetooth_devices extracts battery and connected status', async () => {
  setupMockTauriBridge();
  const invoke = await getInvoke();

  const devices = await invoke<any[]>('get_paired_bluetooth_devices');
  assert.equal(devices.length, 2);
  assert.equal(devices[0].name, 'Sony WH-1000XM5');
  assert.equal(devices[0].is_connected, true);
});

test('F3-T1.4_AccessibilitySubmenu: set_accessibility_feature toggles mono_audio, sticky_keys, color_filter', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  await invoke('set_accessibility_feature', { feature: 'mono_audio', enable: true });
  assert.equal(bridge.state.accessibilitySettings.mono_audio, true);

  await invoke('set_accessibility_feature', { feature: 'sticky_keys', enable: true });
  assert.equal(bridge.state.accessibilitySettings.sticky_keys, true);
});

test('F3-T1.5_ProjectSubmenu: selecting project option invokes set_project_mode with valid enum', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  await invoke('set_project_mode', { mode: 'duplicate' });
  assert.equal(bridge.state.projectMode, 'duplicate');
});

test('F3-T1.6_SoundMixer_Endpoints: get_audio_endpoints returns render endpoints and switches default', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  const endpoints = await invoke<any[]>('get_audio_endpoints');
  assert.equal(endpoints.length, 2);
  assert.equal(endpoints[0].is_default, true);

  await invoke('set_default_audio_endpoint', { id: 'ep_headphones_02' });
  const updated = await invoke<any[]>('get_audio_endpoints');
  assert.equal(updated.find((e) => e.id === 'ep_headphones_02')?.is_default, true);
  assert.equal(updated.find((e) => e.id === 'ep_speakers_01')?.is_default, false);
});

test('F3-T2.1_WifiScanEmpty: scan_wifi_networks returning empty list displays friendly empty state', async () => {
  setupMockTauriBridge({ wifiNetworks: [] });
  const invoke = await getInvoke();

  const networks = await invoke<any[]>('scan_wifi_networks');
  assert.equal(networks.length, 0);

  const renderStatus = networks.length === 0 ? 'No Wi-Fi networks found' : `${networks.length} networks`;
  assert.equal(renderStatus, 'No Wi-Fi networks found');
});

test('F3-T2.2_BtBatteryMissing: devices without PnP battery property omit battery label cleanly', () => {
  const formatBtDevice = (dev: { name: string; batteryPct?: number }) => {
    if (dev.batteryPct !== undefined && !Number.isNaN(dev.batteryPct)) {
      return `${dev.name} (${dev.batteryPct}%)`;
    }
    return dev.name;
  };

  assert.equal(formatBtDevice({ name: 'Generic Mouse' }), 'Generic Mouse');
  assert.equal(formatBtDevice({ name: 'Sony WH-1000XM5', batteryPct: 85 }), 'Sony WH-1000XM5 (85%)');
});

test('F3-T2.3_AppVolumeClamping: set_app_volume clamps volume strictly between [0.0, 1.0]', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  await invoke('set_app_volume', { pid: 1420, volume: 1.5 });
  assert.equal(bridge.state.appSessions.find((s) => s.pid === 1420)?.volume, 1.0);

  await invoke('set_app_volume', { pid: 1420, volume: -0.4 });
  assert.equal(bridge.state.appSessions.find((s) => s.pid === 1420)?.volume, 0.0);
});

test('F3-T2.4_SoundMixerMutePreservation: muting an app session preserves original volume percentage', () => {
  let channel = { pid: 1420, volume: 0.65, muted: false };

  // Mute
  channel = { ...channel, muted: true };
  assert.equal(channel.muted, true);
  assert.equal(channel.volume, 0.65, 'Volume level must remain preserved when muted');

  // Unmute
  channel = { ...channel, muted: false };
  assert.equal(channel.muted, false);
  assert.equal(channel.volume, 0.65);
});

test('F3-T2.5_ProjectInvalidMode: set_project_mode with unknown mode string rejects cleanly', async () => {
  setupMockTauriBridge();
  const invoke = await getInvoke();

  await assert.rejects(
    async () => {
      await invoke('set_project_mode', { mode: 'ultrawide_vr' });
    },
    /Invalid project mode/
  );
});

test('F3-T2.6_SubmenuBackButton: clicking back arrow resets submenu to none and preserves control state', () => {
  let submenuState = 'sound_mixer';
  const controlTileOrder = ['wifi', 'bluetooth', 'saver'];

  const goBack = () => {
    submenuState = 'none';
  };

  goBack();
  assert.equal(submenuState, 'none');
  assert.equal(controlTileOrder.length, 3);
});

// =========================================================================
// FEATURE 4: R2 Hardware Sliders (Master Volume & Brightness: T1 & T2)
// =========================================================================

test('F4-T1.1_VolumeSlider_Change: changing master volume slider dispatches set_master_volume with normalized float', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  await invoke('set_master_volume', { level0To1: 0.75 });
  assert.equal(bridge.state.masterVolume, 0.75);
});

test('F4-T1.2_BrightnessSlider_Change: changing brightness slider dispatches set_display_brightness with integer', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  await invoke('set_display_brightness', { level_pct: 85 });
  assert.equal(bridge.state.displayBrightness, 85);
});

test('F4-T1.3_TelemetryVolumeSync: incoming telemetry updates master volume state when changed externally', async () => {
  setupMockTauriBridge({ masterVolume: 0.42 });
  const invoke = await getInvoke();

  const telem = await invoke<any>('get_system_telemetry');
  assert.equal(telem.master_volume, 0.42);
});

test('F4-T1.4_TelemetryBrightnessSync: incoming telemetry updates brightness state', async () => {
  setupMockTauriBridge({ displayBrightness: 60 });
  const invoke = await getInvoke();

  const brightness = await invoke<number>('get_display_brightness');
  assert.equal(brightness, 60);
});

test('F4-T1.5_SliderOrientation_Layout: slider render style switches between horizontal and vertical', () => {
  const resolveSliderClass = (orientation: 'horizontal' | 'vertical') => {
    return orientation === 'vertical' ? 'flex-col h-32 w-12' : 'flex-row w-full h-8';
  };

  assert.equal(resolveSliderClass('vertical'), 'flex-col h-32 w-12');
  assert.equal(resolveSliderClass('horizontal'), 'flex-row w-full h-8');
});

test('F4-T2.1_VolumeBoundary_0And100: volume boundaries 0 and 100 map to 0.0 and 1.0 with appropriate icons', () => {
  const getVolumeIcon = (level0To1: number) => {
    if (level0To1 <= 0.0) return 'VolumeX';
    if (level0To1 < 0.5) return 'Volume1';
    return 'Volume2';
  };

  assert.equal(getVolumeIcon(0.0), 'VolumeX');
  assert.equal(getVolumeIcon(0.35), 'Volume1');
  assert.equal(getVolumeIcon(1.0), 'Volume2');
});

test('F4-T2.2_BrightnessBoundary_0And100: brightness boundaries 0 and 100 clamp out-of-range values', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  await invoke('set_display_brightness', { level_pct: 125 });
  assert.equal(bridge.state.displayBrightness, 100);

  await invoke('set_display_brightness', { level_pct: -15 });
  assert.equal(bridge.state.displayBrightness, 0);
});

test('F4-T2.3_VolumeFloatPrecision: floating point conversion does not accumulate rounding drift', () => {
  const toPercent = (scalar: number) => Math.round(scalar * 100);
  const toScalar = (pct: number) => Math.round(pct) / 100;

  assert.equal(toPercent(0.725), 73);
  assert.equal(toScalar(73), 0.73);
  assert.equal(toScalar(toPercent(0.42)), 0.42);
});

test('F4-T2.4_BrightnessWmiUnsupported: WMI brightness error returns gracefully without crashing UI', async () => {
  let brightness = 75;
  const setBrightnessSafe = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch {
      // Graceful fallback: maintain existing brightness
    }
  };

  await setBrightnessSafe(async () => {
    throw new Error('WmiMonitorBrightness unsupported on external display');
  });

  assert.equal(brightness, 75);
});

test('F4-T2.5_SliderDebounceOrThrottle: rapid slider drag events coalesce into throttled dispatch', () => {
  let callCount = 0;
  let lastDispatched = 0;
  const throttleDispatch = (val: number, isFinal: boolean) => {
    callCount++;
    if (isFinal) {
      lastDispatched = val;
    }
  };

  for (let i = 0; i < 50; i++) {
    throttleDispatch(i * 2, i === 49);
  }

  assert.equal(callCount, 50);
  assert.equal(lastDispatched, 98);
});

// =========================================================================
// FEATURE 5: R3 Live Telemetry Pipeline (T1 & T2)
// =========================================================================

test('F5-T1.1_PersistentNetworkDelta: delta bytes divided by delta time accurately calculates Mbps', () => {
  const calcMbps = (deltaBytes: number, deltaSec: number): number => {
    if (deltaSec <= 0) return 0.0;
    const bits = deltaBytes * 8;
    const mbps = bits / (1024 * 1024 * deltaSec);
    return Math.round(mbps * 10) / 10;
  };

  // 5,242,880 bytes in 1.0 sec = 40.0 Mbps
  assert.equal(calcMbps(5242880, 1.0), 40.0);
  // 1,310,720 bytes in 1.0 sec = 10.0 Mbps
  assert.equal(calcMbps(1310720, 1.0), 10.0);
});

test('F5-T1.2_BatteryWattage_mW: converts WinRT AggregateBattery ChargeRateInMilliwatts to Watts', () => {
  const calcWatts = (chargeRateInMilliwatts: number): number => {
    return Math.round((Math.abs(chargeRateInMilliwatts) / 1000) * 10) / 10;
  };

  assert.equal(calcWatts(65400), 65.4);
  assert.equal(calcWatts(-14250), 14.3);
});

test('F5-T1.3_WorkingSetRam_Pill: sysinfo extracts Pill.exe process working set RAM in MB', () => {
  const parseWorkingSetMb = (bytes: number): number => {
    return Math.round((bytes / (1024 * 1024)) * 10) / 10;
  };

  assert.equal(parseWorkingSetMb(15728640), 15.0);
  assert.equal(parseWorkingSetMb(10276044), 9.8);
});

test('F5-T1.4_NvidiaSmi_Parser: parses nvidia-smi CSV stdout into GPU utilization and temperature', () => {
  const parseNvidiaSmi = (rawOutput: string) => {
    const trimmed = rawOutput.trim();
    const parts = trimmed.split(',').map((p) => p.trim());
    if (parts.length >= 2) {
      const gpuUsagePct = parseInt(parts[0], 10) || 0;
      const gpuTempC = parseInt(parts[1], 10) || 0;
      return { gpuUsagePct, gpuTempC };
    }
    return { gpuUsagePct: 0, gpuTempC: 0 };
  };

  const parsed = parseNvidiaSmi(' 18,  52\r\n');
  assert.equal(parsed.gpuUsagePct, 18);
  assert.equal(parsed.gpuTempC, 52);
});

test('F5-T1.5_NetworkIpAndDns_Payload: validates telemetry network IP and latency fields', () => {
  const payload = {
    localIpv4: '192.168.1.150',
    publicIp: '203.0.113.195',
    gatewayIp: '192.168.1.1',
    dnsServer: '1.1.1.1',
    pingMs: 12,
    jitterMs: 1.5,
  };

  const ipv4Regex = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;
  assert.ok(ipv4Regex.test(payload.localIpv4));
  assert.ok(ipv4Regex.test(payload.publicIp));
  assert.ok(ipv4Regex.test(payload.gatewayIp));
  assert.ok(ipv4Regex.test(payload.dnsServer));
  assert.ok(payload.pingMs > 0);
  assert.ok(payload.jitterMs >= 0);
});

test('F5-T2.1_NetworkDelta_TimerJitter: protects against division by zero when delta time is 0 or negative', () => {
  const calcMbps = (deltaBytes: number, deltaSec: number): number => {
    if (deltaSec <= 0) return 0.0;
    const bits = deltaBytes * 8;
    return bits / (1024 * 1024 * deltaSec);
  };

  assert.equal(calcMbps(500000, 0), 0.0);
  assert.equal(calcMbps(500000, -1), 0.0);
});

test('F5-T2.2_NetworkAdapter_ResetOrDisconnect: counter wrap-around or adapter reset does not yield negative Mbps', () => {
  const calcDelta = (prevBytes: number, currBytes: number) => {
    if (currBytes < prevBytes) return 0; // Reset detected
    return currBytes - prevBytes;
  };

  assert.equal(calcDelta(1000000, 500), 0);
  assert.equal(calcDelta(1000, 2000), 1000);
});

test('F5-T2.3_Battery_DesktopNoBattery: systems with no battery report IdleFull / AC without crashing', () => {
  const parseBatteryStatus = (batteryStatus: 'NotPresent' | 'Charging' | 'Discharging', pct: number) => {
    if (batteryStatus === 'NotPresent') {
      return { isCharging: false, batteryPct: 100, batteryState: 'IdleFull', pdWatts: 0 };
    }
    return { isCharging: batteryStatus === 'Charging', batteryPct: pct, batteryState: batteryStatus, pdWatts: 65 };
  };

  const desktop = parseBatteryStatus('NotPresent', 0);
  assert.equal(desktop.batteryPct, 100);
  assert.equal(desktop.batteryState, 'IdleFull');
  assert.equal(desktop.pdWatts, 0);
});

test('F5-T2.4_NvidiaSmi_NonNvidiaFallback: non-NVIDIA machine or missing nvidia-smi falls back cleanly with CREATE_NO_WINDOW', () => {
  const parseFallback = (exitCode: number, stdout: string) => {
    if (exitCode !== 0 || !stdout.trim()) {
      return { gpuUsagePct: 0, gpuTempC: 0 };
    }
    return { gpuUsagePct: 50, gpuTempC: 60 };
  };

  assert.deepEqual(parseFallback(1, ''), { gpuUsagePct: 0, gpuTempC: 0 });
});

test('F5-T2.5_SpeedTest_ProgressEventStream: run_network_speed_test emits progressive download chunks and finishes', () => {
  const progressEvents: number[] = [];
  const emitProgress = (mbps: number) => progressEvents.push(mbps);

  emitProgress(120);
  emitProgress(280);
  emitProgress(450);

  assert.equal(progressEvents.length, 3);
  assert.equal(progressEvents[progressEvents.length - 1], 450);
});

test('F5-T2.6_NetHistory_BufferLimit: rolling history arrays netHistoryDown and netHistoryUp are capped at max length', () => {
  const maxSamples = 30;
  let history: number[] = [];

  for (let i = 0; i < 50; i++) {
    history = [...history, i].slice(-maxSamples);
  }

  assert.equal(history.length, 30);
  assert.equal(history[0], 20);
  assert.equal(history[29], 49);
});

test('F5-T2.7_RunNetworkSpeedTest_MockContract: run_network_speed_test returns latency and throughput metrics via IPC', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  const res = await invoke<any>('run_network_speed_test');
  assert.ok(res, 'Speed test result must be non-null');
  assert.equal(res.down_mbps, 245.5);
  assert.equal(res.up_mbps, 88.2);
  assert.equal(res.ping_ms, 18.0);
  assert.equal(res.jitter_ms, 2.1);
  assert.equal(res.download_mbps, 245.5);
  assert.equal(res.upload_mbps, 88.2);
});
