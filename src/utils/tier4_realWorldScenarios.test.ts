import test from 'node:test';
import assert from 'node:assert/strict';
import { setupMockTauriBridge } from './testMockTauriBridge';
import { classifyClipboardPayload } from './customizationLogic';
import { computeCrc32 } from './zipBuilder';

// Helper for invoke in tests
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

// =========================================================================
// TIER 4: End-to-End Real-World Application Scenarios (5 Scenarios)
// =========================================================================

test('Tier 4 - Scenario 1: Quick Settings Hardware Toggle (Full End-User Workflow)', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  // Step 1: Initial verification of all 5 hardware controls
  assert.equal(bridge.state.wifiEnabled, true);
  assert.equal(bridge.state.bluetoothEnabled, true);
  assert.equal(bridge.state.nightLightEnabled, false);
  assert.equal(bridge.state.masterVolume, 0.7);
  assert.equal(bridge.state.displayBrightness, 80);

  // Step 2: User toggles Wi-Fi OFF then ON
  const wifiOff = await invoke<boolean>('toggle_wifi_radio', { enable: false });
  assert.equal(wifiOff, false);
  assert.equal(bridge.state.wifiEnabled, false);
  const wifiOn = await invoke<boolean>('toggle_wifi_radio', { enable: true });
  assert.equal(wifiOn, true);
  assert.equal(bridge.state.wifiEnabled, true);

  // Step 3: User toggles Bluetooth OFF then ON
  const btOff = await invoke<boolean>('toggle_bluetooth_radio', { enable: false });
  assert.equal(btOff, false);
  const btOn = await invoke<boolean>('toggle_bluetooth_radio', { enable: true });
  assert.equal(btOn, true);
  assert.equal(bridge.state.bluetoothEnabled, true);

  // Step 4: User toggles Night Light
  const nlOn = await invoke<boolean>('toggle_night_light');
  assert.equal(nlOn, true);
  assert.equal(bridge.state.nightLightEnabled, true);

  // Step 5: User adjusts Master Volume slider to 0.42
  await invoke('set_master_volume', { level0To1: 0.42 });
  assert.equal(bridge.state.masterVolume, 0.42);

  // Step 6: User adjusts Brightness slider to 65%
  await invoke('set_display_brightness', { level_pct: 65 });
  assert.equal(bridge.state.displayBrightness, 65);

  // Step 7: Telemetry poll reflects the unified updated hardware state
  const telem = await invoke<any>('get_system_telemetry');
  assert.equal(telem.master_volume, 0.42);
  assert.equal(telem.night_light_enabled, true);
});

test('Tier 4 - Scenario 2: Submenu Device Discovery (Wi-Fi, Bluetooth & Sound Mixer)', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  // 1. Wi-Fi Scanner Submenu
  const wifiNetworks = await invoke<any[]>('scan_wifi_networks');
  assert.ok(Array.isArray(wifiNetworks) && wifiNetworks.length > 0);
  for (const net of wifiNetworks) {
    assert.ok(typeof net.ssid === 'string' && net.ssid.length > 0);
    assert.ok(net.signal_bars >= 0 && net.signal_bars <= 5);
    assert.ok(net.freq_ghz > 2.0 && net.freq_ghz < 7.0);
    assert.ok(typeof net.is_secured === 'boolean');
  }

  // 2. Bluetooth Paired Peripherals Submenu
  const btDevices = await invoke<any[]>('get_paired_bluetooth_devices');
  assert.ok(Array.isArray(btDevices) && btDevices.length > 0);
  for (const dev of btDevices) {
    assert.ok(typeof dev.name === 'string');
    assert.ok(typeof dev.id === 'string');
    assert.ok(typeof dev.is_connected === 'boolean');
  }

  // 3. Sound Mixer Endpoints Submenu & Default Output Switching
  const endpoints = await invoke<any[]>('get_audio_endpoints');
  assert.ok(endpoints.length >= 2);
  const originalDefault = endpoints.find((e) => e.is_default);
  assert.ok(originalDefault);

  // Switch to non-default endpoint
  const target = endpoints.find((e) => !e.is_default)!;
  await invoke('set_default_audio_endpoint', { id: target.id });
  const updatedEndpoints = await invoke<any[]>('get_audio_endpoints');
  const newDefault = updatedEndpoints.find((e) => e.is_default);
  assert.equal(newDefault?.id, target.id);

  // 4. Per-App Volume Mixer
  const appSessions = await invoke<any[]>('get_app_volume_sessions');
  assert.ok(appSessions.length >= 1);
  const app = appSessions[0];
  await invoke('set_app_volume', { pid: app.pid, volume: 0.25 });
  const updatedAppSessions = await invoke<any[]>('get_app_volume_sessions');
  assert.equal(updatedAppSessions.find((s) => s.pid === app.pid)?.volume, 0.25);
});

test('Tier 4 - Scenario 3: Smart Clipboard File & Snip Workflow (StorageItems & Deduplication)', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  // Step 1: User clicks Screen Snip tile -> launch_screen_snip is invoked
  await invoke('launch_screen_snip');

  // Step 2: Screen snip emits clipboard record
  const snip1Bytes = new Uint8Array(1024 * 1024).fill(200);
  const snip1Hash = computeSampledHash256(snip1Bytes);
  const snipRecord1 = {
    id: 'snip-1',
    text: 'Captured Screen Snip',
    category: 'image' as const,
    badge_code: 'PNG' as const,
    source: 'Screen Snip',
    preview_image_data_url: 'data:image/png;base64,mock1',
    file_size_label: '1024 KB',
    timestamp_ms: Date.now(),
    pinned: false,
    sampleHash: snip1Hash,
  };
  bridge.emit('pill://clipboard-item-added', snipRecord1);

  // Step 3: Consecutive snip with SAME dimension but DIFFERENT pixel content
  const snip2Bytes = new Uint8Array(1024 * 1024).fill(200);
  const step = snip2Bytes.length / 256;
  snip2Bytes[Math.floor(100 * step)] = 50; // Modified pixel in sampled grid
  const snip2Hash = computeSampledHash256(snip2Bytes);
  assert.notEqual(snip1Hash, snip2Hash, 'Modified screenshot must have distinct sampled hash');

  const snipRecord2 = {
    ...snipRecord1,
    id: 'snip-2',
    sampleHash: snip2Hash,
    preview_image_data_url: 'data:image/png;base64,mock2',
  };
  bridge.emit('pill://clipboard-item-added', snipRecord2);

  // Step 4: Explorer copies multiple files (StorageItems)
  const classification = classifyClipboardPayload('ReleaseNotes.docx');
  assert.equal(classification.category, 'document');
  assert.equal(classification.badgeCode, 'DOCX');

  const fileClassification = classifyClipboardPayload('DistributionArchive.zip');
  assert.equal(fileClassification.category, 'archive');
  assert.equal(fileClassification.badgeCode, 'ZIP');

  // Verify event emission log contains both snips
  const snipEvents = bridge.state.eventsEmitted.filter((e) => e.event === 'pill://clipboard-item-added');
  assert.equal(snipEvents.length, 2);
});

test('Tier 4 - Scenario 4: Media Playback & Privacy Cloak Dynamic Matrix', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  // Step 1: Poll current GSMTC track
  const track = await invoke<any>('get_current_media_track');
  assert.equal(track.title, 'Solstice Euphoria');
  assert.equal(track.is_playing, true);

  // Step 2: User triggers playback control: play/pause toggle & seek
  await invoke('media_control_action', { action: 'play_pause' });
  assert.equal(bridge.state.mediaTrack?.is_playing, false);
  await invoke('media_control_action', { action: 'seek', seekSec: 90 });
  assert.equal(bridge.state.mediaTrack?.position_sec, 90);

  // Step 3: Privacy Cloak Matrix
  // Matrix A: Mask ON, Pill Expanded -> WDA_EXCLUDEFROMCAPTURE (0x11)
  await invoke('apply_privacy_cloak', {
    privacyMaskEnabled: true,
    publicPassthroughHud: false,
    isCollapsedPublicHudOnly: false,
  });
  assert.equal(bridge.state.currentAffinity, 0x11);

  // Matrix B: User shares screen, collapses Pill with publicPassthroughHud ON -> WDA_NONE (0x00)
  await invoke('apply_privacy_cloak', {
    privacyMaskEnabled: true,
    publicPassthroughHud: true,
    isCollapsedPublicHudOnly: true,
  });
  assert.equal(bridge.state.currentAffinity, 0x00);

  // Matrix C: User expands Pill again during meeting -> immediately snaps back to 0x11
  await invoke('apply_privacy_cloak', {
    privacyMaskEnabled: true,
    publicPassthroughHud: true,
    isCollapsedPublicHudOnly: false,
  });
  assert.equal(bridge.state.currentAffinity, 0x11);

  // Matrix D: User disables privacy cloak in Settings -> WDA_NONE (0x00)
  await invoke('apply_privacy_cloak', {
    privacyMaskEnabled: false,
    publicPassthroughHud: false,
    isCollapsedPublicHudOnly: false,
  });
  assert.equal(bridge.state.currentAffinity, 0x00);
});

test('Tier 4 - Scenario 5: AI Assistant Command & Transcription (DPAPI & WASAPI Loopback)', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  // Step 1: DPAPI Key Management
  await invoke('save_custom_api_key', { key: 'AIzaSyAstraProductionKey_2026' });
  assert.equal(await invoke<boolean>('has_custom_api_key'), true);
  assert.equal(await invoke<string | null>('load_custom_api_key'), 'AIzaSyAstraProductionKey_2026');

  // Step 2: System Audio Loopback Recording
  await invoke('start_audio_capture');
  assert.equal(bridge.state.isRecordingAudio, true);

  const base64Wav = await invoke<string>('stop_audio_capture');
  assert.equal(bridge.state.isRecordingAudio, false);
  assert.ok(base64Wav.length > 40);

  // Step 3: Validate WAV audio format
  const wavBytes = Buffer.from(base64Wav, 'base64');
  assert.equal(wavBytes.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(wavBytes.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.equal(wavBytes.subarray(12, 16).toString('ascii'), 'fmt ');
  assert.equal(wavBytes.readUInt16LE(20), 1); // PCM
  assert.equal(wavBytes.readUInt16LE(22), 2); // Stereo
  assert.equal(wavBytes.readUInt32LE(24), 48000); // 48kHz

  // Step 4: Graceful Fallback Handling: clearing API key
  await invoke('clear_custom_api_key');
  assert.equal(await invoke<boolean>('has_custom_api_key'), false);
  assert.equal(await invoke<string | null>('load_custom_api_key'), null);
});
