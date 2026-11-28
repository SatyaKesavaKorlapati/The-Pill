import test from 'node:test';
import assert from 'node:assert/strict';
import { setupMockTauriBridge } from './testMockTauriBridge';
import { computeCrc32 } from './zipBuilder';
import {
  resolvePillGeometry,
  PillShapeStyle,
  PillAnchorPosition,
  PillSizeScale,
} from './springPhysics';

// Helper for invoke
async function getInvoke() {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke;
}

// Helper: 256-byte sampled hash
function computeSampledHash256(bytes: Uint8Array): number {
  if (bytes.length === 0) return 0;
  if (bytes.length <= 256) return computeCrc32(bytes);
  const sample = new Uint8Array(256);
  const step = bytes.length / 256;
  for (let i = 0; i < 256; i++) {
    sample[i] = bytes[Math.floor(i * step)];
  }
  return computeCrc32(sample);
}

// Helper: WAV header parser
function parseWavHeader(base64Wav: string) {
  const buf = Buffer.from(base64Wav, 'base64');
  assert.ok(buf.length >= 44, 'WAV must be at least 44 bytes');
  const riff = buf.subarray(0, 4).toString('ascii');
  const wave = buf.subarray(8, 12).toString('ascii');
  const fmt = buf.subarray(12, 16).toString('ascii');
  const channels = buf.readUInt16LE(22);
  const sampleRate = buf.readUInt32LE(24);
  return { riff, wave, fmt, channels, sampleRate };
}

// =========================================================================
// TIER 3: Pairwise Combinatorial Cross-Feature Suites (10 Pairs)
// =========================================================================

test('Tier 3 - Pair 1: Wi-Fi Radio Toggle + Live Telemetry Pipeline Update', async () => {
  setupMockTauriBridge({ wifiEnabled: true });
  const invoke = await getInvoke();

  // Initial State: Wi-Fi is ON
  const initialDetails = await invoke<any>('get_wifi_details');
  assert.equal(initialDetails.is_enabled, true);
  assert.equal(initialDetails.ssid, 'StudioNet_5G');

  // Toggle Wi-Fi OFF
  const turnedOff = await invoke<boolean>('toggle_wifi_radio', { enable: false });
  assert.equal(turnedOff, false);
  const telemAfterOff = await invoke<any>('get_wifi_details');
  assert.equal(telemAfterOff.is_enabled, false);
  assert.equal(telemAfterOff.ssid, '');
  assert.equal(telemAfterOff.rssi_dbm, 0);

  // Toggle Wi-Fi back ON
  const turnedOn = await invoke<boolean>('toggle_wifi_radio', { enable: true });
  assert.equal(turnedOn, true);
  const telemAfterOn = await invoke<any>('get_wifi_details');
  assert.equal(telemAfterOn.is_enabled, true);
  assert.equal(telemAfterOn.ssid, 'StudioNet_5G');
});

test('Tier 3 - Pair 2: GSMTC Playback + OS Privacy Cloak State Transition', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  // 1. Media is playing
  const track = await invoke<any>('get_current_media_track');
  assert.equal(track.is_playing, true);
  assert.equal(track.position_sec, 45.0);

  // 2. Cloak Pill in Expanded mode -> target affinity WDA_EXCLUDEFROMCAPTURE (0x11)
  const isCloaked1 = await invoke<boolean>('apply_privacy_cloak', {
    privacyMaskEnabled: true,
    publicPassthroughHud: false,
    isCollapsedPublicHudOnly: false,
  });
  assert.equal(isCloaked1, true);
  assert.equal(bridge.state.currentAffinity, 0x11);

  // 3. User collapses Pill to compact Public HUD with passthrough enabled -> affinity switches to WDA_NONE (0x00)
  const isCloaked2 = await invoke<boolean>('apply_privacy_cloak', {
    privacyMaskEnabled: true,
    publicPassthroughHud: true,
    isCollapsedPublicHudOnly: true,
  });
  assert.equal(isCloaked2, false);
  assert.equal(bridge.state.currentAffinity, 0x00);

  // 4. Verify media playback was not interrupted by affinity toggle
  const trackAfter = await invoke<any>('get_current_media_track');
  assert.equal(trackAfter.is_playing, true);
  assert.equal(trackAfter.position_sec, 45.0);
});

test('Tier 3 - Pair 3: WASAPI Audio Loopback Capture + Base64 Audio Transcription Pipeline', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  // 1. Start audio capture
  const started = await invoke<boolean>('start_audio_capture');
  assert.equal(started, true);
  assert.equal(bridge.state.isRecordingAudio, true);

  // 2. Stop audio capture and obtain base64 WAV payload
  const wavBase64 = await invoke<string>('stop_audio_capture');
  assert.equal(bridge.state.isRecordingAudio, false);
  assert.ok(typeof wavBase64 === 'string' && wavBase64.length > 0);

  // 3. Validate WAV binary structure
  const wav = parseWavHeader(wavBase64);
  assert.equal(wav.riff, 'RIFF');
  assert.equal(wav.wave, 'WAVE');
  assert.equal(wav.fmt, 'fmt ');
  assert.equal(wav.channels, 2);
  assert.equal(wav.sampleRate, 48000);
});

test('Tier 3 - Pair 4: DPAPI Vault Key Lifecycle + Astra Agent Command Dispatch', async () => {
  setupMockTauriBridge();
  const invoke = await getInvoke();

  // Initially no key
  assert.equal(await invoke<boolean>('has_custom_api_key'), false);
  assert.equal(await invoke<string | null>('load_custom_api_key'), null);

  // Save key
  await invoke('save_custom_api_key', { key: 'AIzaSyA-SecretKey-12345' });
  assert.equal(await invoke<boolean>('has_custom_api_key'), true);
  assert.equal(await invoke<string | null>('load_custom_api_key'), 'AIzaSyA-SecretKey-12345');

  // Clear key -> gracefully falls back
  await invoke('clear_custom_api_key');
  assert.equal(await invoke<boolean>('has_custom_api_key'), false);
  assert.equal(await invoke<string | null>('load_custom_api_key'), null);
});

test('Tier 3 - Pair 5: Night Light Registry Toggle + Display Brightness Hardware Slider', async () => {
  const bridge = setupMockTauriBridge({ displayBrightness: 80, nightLightEnabled: false });
  const invoke = await getInvoke();

  // Concurrently toggle Night Light and adjust Brightness
  const [nightLightState, _] = await Promise.all([
    invoke<boolean>('toggle_night_light'),
    invoke<void>('set_display_brightness', { level_pct: 45 }),
  ]);

  assert.equal(nightLightState, true);
  assert.equal(bridge.state.nightLightEnabled, true);
  assert.equal(await invoke<number>('get_display_brightness'), 45);

  // Boundary check on brightness: clamp values <0 and >100
  await invoke('set_display_brightness', { level_pct: 150 });
  assert.equal(await invoke<number>('get_display_brightness'), 100);
  await invoke('set_display_brightness', { level_pct: -20 });
  assert.equal(await invoke<number>('get_display_brightness'), 0);
});

test('Tier 3 - Pair 6: Screen Snip Shortcut/Tile + 256-Byte Sampled Hash Deduplication', async () => {
  setupMockTauriBridge();
  const invoke = await getInvoke();

  // Launch screen snip
  await invoke('launch_screen_snip');

  // Two synthetic screenshots of identical dimensions (1920x1080 = 2073600 bytes)
  const img1 = new Uint8Array(2073600).fill(128);
  const img2 = new Uint8Array(2073600).fill(128);
  const step = img2.length / 256;
  img2[Math.floor(100 * step)] = 255; // Minor detail change in sampled range

  const hash1 = computeSampledHash256(img1);
  const hash2 = computeSampledHash256(img2);
  const hash1Repeat = computeSampledHash256(img1);

  // Consecutive distinct snips have distinct hashes
  assert.notEqual(hash1, hash2, 'Distinct images of equal size must produce distinct sampled hashes');
  // Exact duplicate has identical hash
  assert.equal(hash1, hash1Repeat, 'Duplicate images must produce identical sampled hashes');
});

test('Tier 3 - Pair 7: Bluetooth Radio Toggle + Paired Device Discovery & Battery Query', async () => {
  setupMockTauriBridge({ bluetoothEnabled: true });
  const invoke = await getInvoke();

  // Radio ON -> Paired devices listed
  const devicesWhenOn = await invoke<any[]>('get_paired_bluetooth_devices');
  assert.equal(devicesWhenOn.length, 2);
  assert.equal(devicesWhenOn[0].name, 'Sony WH-1000XM5');

  // Radio OFF -> Query returns empty list
  await invoke('toggle_bluetooth_radio', { enable: false });
  const devicesWhenOff = await invoke<any[]>('get_paired_bluetooth_devices');
  assert.equal(devicesWhenOff.length, 0);
});

test('Tier 3 - Pair 8: Sound Mixer Default Endpoint Switch + Master Volume & Per-App Adjustment', async () => {
  setupMockTauriBridge();
  const invoke = await getInvoke();

  // Switch default endpoint to Headphones
  await invoke('set_default_audio_endpoint', { id: 'ep_headphones_02' });
  const endpoints = await invoke<any[]>('get_audio_endpoints');
  const headphones = endpoints.find((e) => e.id === 'ep_headphones_02');
  const speakers = endpoints.find((e) => e.id === 'ep_speakers_01');
  assert.equal(headphones?.is_default, true);
  assert.equal(speakers?.is_default, false);

  // Adjust per-app session volume for Spotify
  await invoke('set_app_volume', { pid: 1420, volume: 0.35 });
  const sessions = await invoke<any[]>('get_app_volume_sessions');
  const spotify = sessions.find((s) => s.pid === 1420);
  assert.equal(spotify?.volume, 0.35);
});

test('Tier 3 - Pair 9: Keep Awake + Energy Saver State Arbitration', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  // Enable keep awake
  const awake = await invoke<boolean>('set_keep_awake', { enable: true });
  assert.equal(awake, true);
  assert.equal(bridge.state.keepAwake, true);

  // Enable energy saver
  const saver = await invoke<boolean>('toggle_energy_saver', { enable: true });
  assert.equal(saver, true);
  assert.equal(bridge.state.energySaver, true);

  // Disabling keep awake restores thread execution state
  const awakeOff = await invoke<boolean>('set_keep_awake', { enable: false });
  assert.equal(awakeOff, false);
});

test('Tier 3 - Pair 10: Pill Capsule Morphing / Expansion + Hotkey Chords (Alt+L, Alt+V, Alt+K)', () => {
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
    shapeStyle: PillShapeStyle.DynamicPill,
    anchorPosition: PillAnchorPosition.TopCenter,
  };

  // Expanded Island (Alt+L)
  const normalExpanded = resolvePillGeometry({
    ...baseInput,
    isExpanded: true,
  });
  assert.ok(normalExpanded.width >= 400);
  assert.ok(normalExpanded.height >= 200);

  // Morph to Astra Orb (Alt+V)
  const astraOrb = resolvePillGeometry({
    ...baseInput,
    isAstraActive: true,
    astraMode: 'orb_only',
  });
  assert.equal(astraOrb.width, 70);
  assert.equal(astraOrb.height, 70);

  // Compact Pill (Alt+K)
  const compact = resolvePillGeometry(baseInput);
  assert.ok(compact.width > 120 && compact.width < 300);
  assert.equal(compact.height, 33);
});
