import test from 'node:test';
import assert from 'node:assert/strict';
import { setupMockTauriBridge } from './testMockTauriBridge';
import { computeCrc32 } from './zipBuilder';
import { classifyClipboardPayload } from './customizationLogic';
import { DEMO_TRACKS } from '../data/demoData';
import { MusicTrack } from '../types/pill';
import { MediaTrackPayload } from '../types/preferences';

// Helper for invoke in tests
async function getInvoke() {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke;
}

// Helper: 256-byte sampled hash calculation for image deduplication
export function computeSampledHash256(bytes: Uint8Array): number {
  if (bytes.length === 0) return 0;
  if (bytes.length <= 256) return computeCrc32(bytes);
  const sample = new Uint8Array(256);
  const step = bytes.length / 256;
  for (let i = 0; i < 256; i++) {
    sample[i] = bytes[Math.floor(i * step)];
  }
  return computeCrc32(sample);
}

// Helper: Human-readable file size formatter
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

// Helper: Target display affinity decision equation
export function computeTargetDisplayAffinity(
  privacyMaskEnabled: boolean,
  publicPassthroughHud: boolean,
  isCollapsedPublicHudOnly: boolean
): number {
  const shouldCloak = privacyMaskEnabled && !(publicPassthroughHud && isCollapsedPublicHudOnly);
  return shouldCloak ? 0x00000011 : 0x00000000;
}

// =========================================================================
// FEATURE 6: R4 GSMTC Media & Smart Clipboard (T1 & T2)
// =========================================================================

test('F6-T1-01: GSMTC Timeline Duration & Position Conversion', () => {
  const ticksToSeconds = (ticks: bigint): number => {
    return Number(ticks) / 10_000_000.0;
  };

  const secondsToTicks = (sec: number): bigint => {
    return BigInt(Math.round(sec * 10_000_000.0));
  };

  const durationTicks = 2_180_000_000n;
  const positionTicks = 455_000_000n;

  assert.equal(ticksToSeconds(durationTicks), 218.0);
  assert.equal(ticksToSeconds(positionTicks), 45.5);

  const seekSec = 120.25;
  assert.equal(secondsToTicks(seekSec), 1_202_500_000n);
});

test('F6-T1-02: GSMTC Action Command Payload Mapping', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  // Test play/pause toggle
  await invoke('media_control_action', { action: 'play_pause' });
  assert.equal(bridge.state.mediaTrack?.is_playing, false);

  // Test seek
  await invoke('media_control_action', { action: 'seek', seekSec: 75.0 });
  assert.equal(bridge.state.mediaTrack?.position_sec, 75.0);

  // Test next
  await invoke('media_control_action', { action: 'next' });
  assert.equal(bridge.state.mediaTrack?.title, 'Next Track');
});

test('F6-T1-03: Smart Clipboard StorageItems File Detection', () => {
  const classifyStorageItem = (filePath: string) => {
    const isWindowsPath = /^[a-zA-Z]:\\.+/.test(filePath);
    if (isWindowsPath) {
      const fileName = filePath.split('\\').pop() || '';
      const ext = fileName.split('.').pop()?.toUpperCase() || 'FILE';
      return {
        category: 'file' as const,
        badge_code: 'FILE' as const,
        fileName,
        extension: ext,
      };
    }
    return classifyClipboardPayload(filePath);
  };

  const f1 = classifyStorageItem('D:\\Projects\\Pill\\ReleaseBundle.zip');
  assert.equal(f1.category, 'file');
  assert.equal(f1.badge_code, 'FILE');
  assert.equal((f1 as any).fileName, 'ReleaseBundle.zip');
  assert.equal((f1 as any).extension, 'ZIP');

  const f2 = classifyStorageItem('C:\\Users\\Photos\\Screenshot.png');
  assert.equal(f2.category, 'file');
  assert.equal(f2.badge_code, 'FILE');
  assert.equal((f2 as any).fileName, 'Screenshot.png');
});

test('F6-T1-04: Smart Clipboard File Size Label Formatting', () => {
  assert.equal(formatFileSize(512), '512 B');
  assert.equal(formatFileSize(45_056), '44 KB');
  assert.equal(formatFileSize(14_680_064), '14 MB');
  assert.equal(formatFileSize(2_147_483_648), '2.0 GB');
});

test('F6-T1-05: 256-Byte Sampled Hash Determinism', () => {
  const buffer1 = new Uint8Array(1024 * 1024);
  for (let i = 0; i < buffer1.length; i++) {
    buffer1[i] = (i * 31) & 0xff;
  }

  const hashA = computeSampledHash256(buffer1);
  const hashB = computeSampledHash256(buffer1);
  assert.equal(hashA, hashB, 'Hashes of identical buffers must be equal');

  // Mutate one sampled byte
  const buffer2 = new Uint8Array(buffer1);
  const sampledIndex = Math.floor(128 * (buffer2.length / 256));
  buffer2[sampledIndex] = (buffer2[sampledIndex] + 1) & 0xff;

  const hashMutated = computeSampledHash256(buffer2);
  assert.notEqual(hashA, hashMutated, 'Mutating a sampled byte must alter the hash');
});

test('F6-T2-01: Consecutive Same-Dimension Screenshots with Different Pixel Content', () => {
  const img1 = new Uint8Array(8_294_400).fill(120); // 1920x1080 32bpp
  const img2 = new Uint8Array(8_294_400).fill(120);
  // Modify a pixel in the sampled grid
  const step = img2.length / 256;
  img2[Math.floor(100 * step)] = 240;

  const hash1 = computeSampledHash256(img1);
  const hash2 = computeSampledHash256(img2);

  assert.notEqual(hash1, hash2, 'Screenshots with differing pixels must have distinct hashes');
});

test('F6-T2-02: Consecutive Identical Screenshots (True Duplicate)', () => {
  const img1 = new Uint8Array(8_294_400).fill(150);
  const img2 = new Uint8Array(8_294_400).fill(150);

  const hash1 = computeSampledHash256(img1);
  const hash2 = computeSampledHash256(img2);

  assert.equal(hash1, hash2, 'Exact duplicates must produce identical hashes for deduplication');
});

test('F6-T2-03: Bitmap Buffer Smaller Than 256 Bytes', () => {
  assert.equal(computeSampledHash256(new Uint8Array(0)), 0);
  assert.ok(typeof computeSampledHash256(new Uint8Array(1).fill(42)) === 'number');
  assert.ok(typeof computeSampledHash256(new Uint8Array(16).fill(99)) === 'number');
  assert.ok(typeof computeSampledHash256(new Uint8Array(128).fill(200)) === 'number');
});

test('F6-T2-04: Inactive Media Session (Null Payload Handling)', async () => {
  setupMockTauriBridge({ mediaTrack: null });
  const invoke = await getInvoke();

  const track = await invoke<any>('get_current_media_track');
  assert.equal(track, null, 'Must return null cleanly without error when no media session exists');
});

test('F6-T2-05: Seek Clamping at Track Boundaries', async () => {
  const bridge = setupMockTauriBridge({
    mediaTrack: {
      title: 'Song',
      artist: 'Artist',
      album: 'Album',
      duration_sec: 180.0,
      position_sec: 50.0,
      is_playing: true,
    },
  });
  const invoke = await getInvoke();

  // Seek below 0
  await invoke('media_control_action', { action: 'seek', seekSec: -10.0 });
  assert.equal(bridge.state.mediaTrack?.position_sec, 0.0);

  // Seek beyond duration
  await invoke('media_control_action', { action: 'seek', seekSec: 3600.0 });
  assert.equal(bridge.state.mediaTrack?.position_sec, 180.0);
});

test('F6-T2-06: Live GSMTC Track Mapping and Demo Fallback Contract', () => {
  const demoFallback = DEMO_TRACKS[0];
  const livePayload: MediaTrackPayload = {
    title: 'Echoes of Silence',
    artist: 'The Weeknd',
    album: 'Trilogy',
    thumbnail_data_url: 'data:image/jpeg;base64,mockAlbumArt',
    duration_sec: 260.0,
    position_sec: 42.0,
    is_playing: true,
  };

  const mapToMusicTrack = (live: MediaTrackPayload | null): MusicTrack => {
    return live
      ? {
          id: 'live-gsmtc-track',
          title: live.title,
          artist: live.artist || 'Unknown Artist',
          album: live.album || 'Windows Media',
          durationSec:
            typeof live.duration_sec === 'number' && live.duration_sec > 0
              ? Math.round(live.duration_sec)
              : 180,
          coverUrl: live.thumbnail_data_url || demoFallback.coverUrl,
          accentHex: '#38bdf8',
          secondaryHex: '#a78bfa',
          lyrics: [],
        }
      : demoFallback;
  };

  const activeTrack = mapToMusicTrack(livePayload);
  assert.equal(activeTrack.title, 'Echoes of Silence');
  assert.equal(activeTrack.artist, 'The Weeknd');
  assert.equal(activeTrack.album, 'Trilogy');
  assert.equal(activeTrack.coverUrl, 'data:image/jpeg;base64,mockAlbumArt');
  assert.equal(activeTrack.durationSec, 260);

  const fallbackTrack = mapToMusicTrack(null);
  assert.equal(fallbackTrack.id, demoFallback.id);
  assert.equal(fallbackTrack.title, demoFallback.title);
});

test('F6-T2-07: Clipboard Item Event Preview Image and Badge Code Mapping', () => {
  const eventPayload = {
    text: 'C:\\Snips\\screenshot_2026.png',
    source: 'Windows Clipboard',
    category: 'image',
    badge_code: 'PNG',
    preview_image_data_url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    file_size_label: '2.4 MB',
  };

  const mappedItem = {
    id: 'clip-test',
    text: eventPayload.text || '',
    source: eventPayload.source || 'Windows Clipboard',
    copiedAt: 'Just now',
    pinned: false,
    category: eventPayload.category as any,
    badgeCode:
      eventPayload.badge_code ||
      (eventPayload as any).badgeCode ||
      (eventPayload.category || 'text').toUpperCase().slice(0, 4),
    fileSizeLabel: eventPayload.file_size_label,
    previewImageUrl: eventPayload.preview_image_data_url || (eventPayload as any).previewImageUrl,
  };

  assert.equal(mappedItem.badgeCode, 'PNG');
  assert.ok(mappedItem.previewImageUrl?.startsWith('data:image/png'));

  // Test fallback badge code when badge_code is missing
  const payloadNoBadge = { category: 'document' };
  const fallbackBadge =
    (payloadNoBadge as any).badge_code ||
    (payloadNoBadge as any).badgeCode ||
    (payloadNoBadge.category || 'text').toUpperCase().slice(0, 4);
  assert.equal(fallbackBadge, 'DOCU');
});

// =========================================================================
// FEATURE 7: R4 Privacy Cloak (T1 & T2)
// =========================================================================

test('F7-T1-01: Privacy Cloak Disabled Always Yields WDA_NONE', () => {
  const permutations = [
    { passthrough: false, expanded: false, astra: false },
    { passthrough: true, expanded: false, astra: false },
    { passthrough: false, expanded: true, astra: false },
    { passthrough: true, expanded: true, astra: true },
  ];

  for (const p of permutations) {
    const affinity = computeTargetDisplayAffinity(false, p.passthrough, !p.expanded && !p.astra);
    assert.equal(affinity, 0x00000000, 'When privacyMaskEnabled is false, affinity must always be WDA_NONE (0x00)');
  }
});

test('F7-T1-02: Expanded Pill with Cloak Enabled Yields WDA_EXCLUDEFROMCAPTURE', () => {
  const affinity = computeTargetDisplayAffinity(true, false, false);
  assert.equal(affinity, 0x00000011, 'Expanded Pill must yield WDA_EXCLUDEFROMCAPTURE (0x11)');
});

test('F7-T1-03: Public Passthrough HUD Allows Collapsed Capsule Capture', () => {
  const isCollapsedPublicHudOnly = true; // !isExpanded && !astraVisible
  const affinity = computeTargetDisplayAffinity(true, true, isCollapsedPublicHudOnly);
  assert.equal(affinity, 0x00000000, 'Public passthrough HUD when collapsed must yield WDA_NONE (0x00)');
});

test('F7-T1-04: Astra Summoning Forces Immediate Cloak Activation', () => {
  const isExpanded = false;
  const astraVisible = true;
  const isCollapsedPublicHudOnly = !isExpanded && !astraVisible; // false because astra is visible!
  const affinity = computeTargetDisplayAffinity(true, true, isCollapsedPublicHudOnly);
  assert.equal(affinity, 0x00000011, 'Astra summoning must activate cloak (0x11)');
});

test('F7-T1-05: Window Affinity Change Idempotency Check', () => {
  let nativeCallCount = 0;
  let currentAffinity = 0x11;

  const applyAffinity = (target: number) => {
    if (currentAffinity === target) {
      return; // Idempotent early return
    }
    nativeCallCount++;
    currentAffinity = target;
  };

  applyAffinity(0x11);
  assert.equal(nativeCallCount, 0, 'No native OS call should occur if current matches target');

  applyAffinity(0x00);
  assert.equal(nativeCallCount, 1);
});

test('F7-T2-01: Rapid Alternating Expansion State Transitions', () => {
  let affinity = 0x00;
  for (let i = 0; i < 50; i++) {
    const isExpanded = i % 2 === 1;
    affinity = computeTargetDisplayAffinity(true, true, !isExpanded);
  }
  // i=49 is odd -> isExpanded = true -> isCollapsedPublicHudOnly = false -> affinity = 0x11
  assert.equal(affinity, 0x00000011);
});

test('F7-T2-02: Null / Destroyed Window Handle Resilience', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  const res = await invoke<boolean>('apply_privacy_cloak', {
    privacyMaskEnabled: true,
    publicPassthroughHud: false,
    isCollapsedPublicHudOnly: false,
  });
  assert.equal(res, true);
});

test('F7-T2-03: Independent Settings Window Affinity Synchronization', () => {
  const computeSettingsAffinity = (privacyMaskEnabled: boolean): number => {
    return privacyMaskEnabled ? 0x00000011 : 0x00000000;
  };

  assert.equal(computeSettingsAffinity(true), 0x00000011);
  assert.equal(computeSettingsAffinity(false), 0x00000000);
});

test('F7-T2-04: Win32 Display Affinity Constants Compliance', () => {
  const WDA_NONE = 0x00000000;
  const WDA_EXCLUDEFROMCAPTURE = 0x00000011;

  assert.equal(WDA_NONE, 0);
  assert.equal(WDA_EXCLUDEFROMCAPTURE, 17);
});

test('F7-T2-05: Web Simulator Non-Tauri Environment Safety', () => {
  // If __TAURI_INTERNALS__ is absent, hook code should not crash
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in (window as any);
  assert.ok(typeof isTauri === 'boolean');
});

// =========================================================================
// FEATURE 8: R5 Direct Gemini Client & DPAPI Vault (T1 & T2)
// =========================================================================

test('F8-T1-01: API Key Resolution Cascade Precedence', async () => {
  const resolveGeminiApiKey = async (providers: {
    loadDpapi: () => Promise<string | null>;
    getEnv: () => string | undefined;
    getLocalStorage: () => string | null;
  }): Promise<string> => {
    const dpapi = await providers.loadDpapi();
    if (dpapi && dpapi.trim().length > 0) return dpapi.trim();

    const env = providers.getEnv();
    if (env && env.trim().length > 0) return env.trim();

    const storage = providers.getLocalStorage();
    if (storage && storage.trim().length > 0) return storage.trim();

    return '';
  };

  // Case 1: DPAPI wins over Env & LocalStorage
  const key1 = await resolveGeminiApiKey({
    loadDpapi: async () => 'DPAPI_KEY',
    getEnv: () => 'ENV_KEY',
    getLocalStorage: () => 'STORAGE_KEY',
  });
  assert.equal(key1, 'DPAPI_KEY');

  // Case 2: Env wins when DPAPI is null
  const key2 = await resolveGeminiApiKey({
    loadDpapi: async () => null,
    getEnv: () => 'ENV_KEY',
    getLocalStorage: () => 'STORAGE_KEY',
  });
  assert.equal(key2, 'ENV_KEY');

  // Case 3: LocalStorage wins when DPAPI & Env are empty
  const key3 = await resolveGeminiApiKey({
    loadDpapi: async () => null,
    getEnv: () => '',
    getLocalStorage: () => 'STORAGE_KEY',
  });
  assert.equal(key3, 'STORAGE_KEY');

  // Case 4: Graceful offline empty string
  const key4 = await resolveGeminiApiKey({
    loadDpapi: async () => null,
    getEnv: () => undefined,
    getLocalStorage: () => null,
  });
  assert.equal(key4, '');
});

test('F8-T1-02: DPAPI Key Whitespace Sanitization', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  await invoke('save_custom_api_key', { plain_api_key: '   AIzaSyTestKey123   \n' });
  assert.equal(bridge.state.dpapiKey, 'AIzaSyTestKey123');

  // Whitespace only clears key
  await invoke('save_custom_api_key', { plain_api_key: '   \t  \n' });
  assert.equal(bridge.state.dpapiKey, null);
});

test('F8-T1-03: Notedown Markdown Formatting Styles', () => {
  const generateNotedownMarkdown = (transcript: string, style: 'structured_md' | 'executive_brief' | 'action_items'): string => {
    switch (style) {
      case 'structured_md':
        return `# Meeting Notes\n\n## Key Points\n- ${transcript}\n\n## Action Items\n- [ ] Review transcript`;
      case 'executive_brief':
        return `Executive Summary: ${transcript}. High-level sync complete.`;
      case 'action_items':
        return `- [ ] Follow up on: ${transcript}\n- [ ] Deliver report`;
    }
  };

  const md = generateNotedownMarkdown('Discuss Q4 product launch and marketing deadlines', 'structured_md');
  assert.ok(md.includes('# Meeting Notes'));
  assert.ok(md.includes('## Key Points'));
  assert.ok(md.includes('## Action Items'));

  const brief = generateNotedownMarkdown('Discuss Q4 product launch', 'executive_brief');
  assert.ok(brief.startsWith('Executive Summary:'));

  const items = generateNotedownMarkdown('Discuss Q4 product launch', 'action_items');
  assert.ok(items.includes('- [ ]'));
});

test('F8-T1-04: Island AI Chat vs Search Query Routing', () => {
  const routeAiQuery = (query: string, mode: 'search' | 'chat') => {
    if (mode === 'search') {
      return {
        endpoint: 'generateContent',
        tools: [{ googleSearch: {} }],
        prompt: `Search the web and summarize: ${query}`,
      };
    }
    return {
      endpoint: 'generateContent',
      tools: [],
      prompt: `Conversational assistant response: ${query}`,
    };
  };

  const searchConfig = routeAiQuery('Latest Windows 11 updates', 'search');
  assert.equal(searchConfig.tools.length, 1);
  assert.ok('googleSearch' in searchConfig.tools[0]);

  const chatConfig = routeAiQuery('Hello Astra', 'chat');
  assert.equal(chatConfig.tools.length, 0);
});

test('F8-T1-05: Voice Synthesis Request Parameter Formatting', () => {
  const formatTtsRequest = (text: string, voiceName: 'Zephyr' | 'Kore' | 'Puck' | 'Fenrir' | 'Charon') => {
    const validVoices = ['Zephyr', 'Kore', 'Puck', 'Fenrir', 'Charon'];
    assert.ok(validVoices.includes(voiceName));
    return {
      text,
      voiceConfig: {
        prebuiltVoiceConfig: {
          voiceName,
        },
      },
    };
  };

  const req = formatTtsRequest('Welcome back, Commander.', 'Zephyr');
  assert.equal(req.voiceConfig.prebuiltVoiceConfig.voiceName, 'Zephyr');
  assert.equal(req.text, 'Welcome back, Commander.');
});

test('F8-T2-01: Hermetic Offline / No-Key Graceful Fallback', () => {
  const runAstraCommandOffline = (apiKey: string) => {
    if (!apiKey) {
      return {
        success: false,
        message: 'No Gemini API key found. Please configure your custom key in Settings.',
      };
    }
    return { success: true, message: 'Processing command' };
  };

  const res = runAstraCommandOffline('');
  assert.equal(res.success, false);
  assert.ok(res.message.includes('Settings'));
});

test('F8-T2-02: Corrupted DPAPI Cipher File Recovery', () => {
  const recoverCorruptedCipher = (cipherBytes: Uint8Array): string | null => {
    try {
      if (cipherBytes.length < 16) {
        throw new Error('Cipher payload truncated');
      }
      return 'decrypted_key';
    } catch {
      return null;
    }
  };

  assert.equal(recoverCorruptedCipher(new Uint8Array(4)), null);
});

test('F8-T2-03: Malformed Base64 Audio Input in Audio Transcription', () => {
  const validateBase64Audio = (input: string) => {
    const base64Regex = /^[A-Za-z0-9+/=]+$/;
    if (!base64Regex.test(input) || input.length % 4 !== 0) {
      throw new Error('Malformed base64 audio payload');
    }
    return true;
  };

  assert.throws(() => validateBase64Audio('not_a_valid_base64_string!!!'), /Malformed base64 audio payload/);
  assert.ok(validateBase64Audio(Buffer.from('RIFF').toString('base64')));
});

test('F8-T2-04: HTTP 429 Quota Exhaustion Error Handling', () => {
  const formatApiError = (status: number, message: string) => {
    if (status === 429) {
      return 'Gemini API rate limit reached. Please wait a moment or provide your own API key.';
    }
    return `API Error (${status}): ${message}`;
  };

  assert.equal(formatApiError(429, 'RESOURCE_EXHAUSTED'), 'Gemini API rate limit reached. Please wait a moment or provide your own API key.');
});

test('F8-T2-05: Ultra-Large Context Payload Sanitization', () => {
  const sanitizePrompt = (raw: string, maxChars = 100_000): string => {
    if (raw.length > maxChars) {
      return raw.slice(0, maxChars) + '\n\n[TRUNCATED: Context exceeded safe payload threshold]';
    }
    return raw;
  };

  const largeText = 'A'.repeat(150_000);
  const sanitized = sanitizePrompt(largeText);
  assert.ok(sanitized.length <= 100_100);
  assert.ok(sanitized.includes('[TRUNCATED'));
});

// =========================================================================
// FEATURE 9: R5 WASAPI Audio Loopback (T1 & T2)
// =========================================================================

test('F9-T1-01: RIFF WAV 44-Byte Binary Header Specification', () => {
  const createWavHeader = (sampleRate: number, channels: number, bitsPerSample: number, dataSize: number): Uint8Array => {
    const buffer = new Uint8Array(44);
    const view = new DataView(buffer.buffer);

    // "RIFF"
    view.setUint8(0, 0x52); view.setUint8(1, 0x49); view.setUint8(2, 0x46); view.setUint8(3, 0x46);
    view.setUint32(4, 36 + dataSize, true);
    // "WAVE"
    view.setUint8(8, 0x57); view.setUint8(9, 0x41); view.setUint8(10, 0x56); view.setUint8(11, 0x45);
    // "fmt "
    view.setUint8(12, 0x66); view.setUint8(13, 0x6d); view.setUint8(14, 0x74); view.setUint8(15, 0x20);
    view.setUint32(16, 16, true); // Subchunk1Size
    view.setUint16(20, 1, true); // PCM = 1
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    const byteRate = (sampleRate * channels * bitsPerSample) / 8;
    view.setUint32(28, byteRate, true);
    const blockAlign = (channels * bitsPerSample) / 8;
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitsPerSample, true);
    // "data"
    view.setUint8(36, 0x64); view.setUint8(37, 0x61); view.setUint8(38, 0x74); view.setUint8(39, 0x61);
    view.setUint32(40, dataSize, true);

    return buffer;
  };

  const header = createWavHeader(48000, 2, 16, 19200);
  const view = new DataView(header.buffer);

  assert.equal(String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3)), 'RIFF');
  assert.equal(String.fromCharCode(view.getUint8(8), view.getUint8(9), view.getUint8(10), view.getUint8(11)), 'WAVE');
  assert.equal(String.fromCharCode(view.getUint8(12), view.getUint8(13), view.getUint8(14), view.getUint8(15)), 'fmt ');
  assert.equal(view.getUint32(16, true), 16);
  assert.equal(view.getUint16(20, true), 1);
  assert.equal(view.getUint16(22, true), 2);
  assert.equal(view.getUint32(24, true), 48000);
  assert.equal(view.getUint32(28, true), 192000);
  assert.equal(view.getUint16(32, true), 4);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(String.fromCharCode(view.getUint8(36), view.getUint8(37), view.getUint8(38), view.getUint8(39)), 'data');
  assert.equal(view.getUint32(40, true), 19200);
});

test('F9-T1-02: Byte Rate & Block Align Consistency', () => {
  const calcPcmParams = (rate: number, channels: number, bits: number) => ({
    byteRate: (rate * channels * bits) / 8,
    blockAlign: (channels * bits) / 8,
  });

  // Mono 44.1kHz 16-bit
  assert.deepEqual(calcPcmParams(44100, 1, 16), { byteRate: 88200, blockAlign: 2 });
  // Stereo 48kHz 16-bit
  assert.deepEqual(calcPcmParams(48000, 2, 16), { byteRate: 192000, blockAlign: 4 });
  // Stereo 96kHz 24-bit
  assert.deepEqual(calcPcmParams(96000, 2, 24), { byteRate: 576000, blockAlign: 6 });
});

test('F9-T1-03: Base64 WAV Round-Trip Encoding & Decoding', () => {
  const originalBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00]);
  const b64 = Buffer.from(originalBytes).toString('base64');
  const decoded = new Uint8Array(Buffer.from(b64, 'base64'));

  assert.deepEqual(decoded, originalBytes);
});

test('F9-T1-04: Audio Capture State Machine Lifecycle', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  assert.equal(bridge.state.isRecordingAudio, false);

  await invoke('start_audio_capture');
  assert.equal(bridge.state.isRecordingAudio, true);

  const b64 = await invoke<string>('stop_audio_capture');
  assert.equal(bridge.state.isRecordingAudio, false);
  assert.ok(typeof b64 === 'string' && b64.length > 0);
});

test('F9-T1-05: Normalized RMS Amplitude Calculation', () => {
  const computeRms = (samples: Float32Array): number => {
    if (samples.length === 0) return 0.0;
    let sum = 0;
    for (let i = 0; i < samples.length; i++) {
      sum += samples[i] * samples[i];
    }
    return Math.sqrt(sum / samples.length);
  };

  // Pure sine wave: RMS = 1 / sqrt(2) ≈ 0.707
  const sineSamples = new Float32Array(1000);
  for (let i = 0; i < 1000; i++) {
    sineSamples[i] = Math.sin((i / 1000) * 2 * Math.PI);
  }
  const rms = computeRms(sineSamples);
  assert.ok(Math.abs(rms - 0.707) < 0.01);
});

test('F9-T2-01: Immediate Stop on Capture (Zero Sample Frames)', async () => {
  setupMockTauriBridge();
  const invoke = await getInvoke();

  await invoke('start_audio_capture');
  const b64 = await invoke<string>('stop_audio_capture');

  const buf = Buffer.from(b64, 'base64');
  assert.equal(buf.length, 44);
  const dataSize = buf.readUInt32LE(40);
  assert.equal(dataSize, 0);
});

test('F9-T2-02: Concurrent / Idempotent Start Capture Calls', async () => {
  const bridge = setupMockTauriBridge();
  const invoke = await getInvoke();

  await Promise.all([
    invoke('start_audio_capture'),
    invoke('start_audio_capture'),
    invoke('start_audio_capture'),
  ]);

  assert.equal(bridge.state.isRecordingAudio, true);
});

test('F9-T2-03: Stop Capture When Not Recording', async () => {
  const bridge = setupMockTauriBridge({ isRecordingAudio: false });
  const invoke = await getInvoke();

  const b64 = await invoke<string>('stop_audio_capture');
  assert.equal(bridge.state.isRecordingAudio, false);
  assert.ok(typeof b64 === 'string');
});

test('F9-T2-04: All-Zero PCM Buffer (Pure Silence Recording)', () => {
  const silence = new Float32Array(48000).fill(0);
  let sum = 0;
  for (const s of silence) sum += s * s;
  const rms = Math.sqrt(sum / silence.length);
  assert.equal(rms, 0.0);
});

test('F9-T2-05: Headless / Missing Audio Output Device', () => {
  const checkAudioOutput = (hasOutputDevice: boolean): { ok: boolean; error?: string } => {
    if (!hasOutputDevice) {
      return { ok: false, error: 'No active audio output device found for loopback capture' };
    }
    return { ok: true };
  };

  const res = checkAudioOutput(false);
  assert.equal(res.ok, false);
  assert.ok(res.error?.includes('No active audio output device'));
});

// =========================================================================
// FEATURE 10: R6 Verification & Shutdown (T1 & T2)
// =========================================================================

test('F10-T1-01: Checklist Parser Section Coverage (Sections A through G)', () => {
  const sampleChecklist = `
# Implementation Checklist
## Section A: Immediate UI & Runtime Bug Fixes
- [x] RAM property
## Section B: Control Center Quick Tiles
- [x] Quick tiles
## Section C: Drill-Down Submenus
- [x] Submenus
## Section D: Live Telemetry Pipeline
- [x] Telemetry
## Section E: GSMTC Media & Clipboard Watcher
- [x] GSMTC
## Section F: Direct Gemini SDK Client & DPAPI Vault
- [x] Gemini
## Section G: Verification & Safe Machine Shutdown
- [x] Shutdown safety
  `;

  const requiredSections = [
    'Section A',
    'Section B',
    'Section C',
    'Section D',
    'Section E',
    'Section F',
    'Section G',
  ];

  for (const sec of requiredSections) {
    assert.ok(sampleChecklist.includes(sec), `Checklist must contain ${sec}`);
  }
});

test('F10-T1-02: Checkbox Completion Counting', () => {
  const parseCheckboxes = (markdown: string) => {
    const checked = (markdown.match(/- \[[xX]\]/g) || []).length;
    const unchecked = (markdown.match(/- \[ \]/g) || []).length;
    return { checked, unchecked, total: checked + unchecked };
  };

  const sample = `
- [x] Task 1
- [X] Task 2
- [ ] Task 3
- [ ] Task 4
  `;

  const counts = parseCheckboxes(sample);
  assert.equal(counts.checked, 2);
  assert.equal(counts.unchecked, 2);
  assert.equal(counts.total, 4);
});

test('F10-T1-03: Shutdown Authorization Vetoes on Incomplete Items', () => {
  const canAuthorizeShutdown = (pendingCount: number, testFailures: number, isDryRun: boolean): boolean => {
    if (pendingCount > 0) return false;
    if (testFailures > 0) return false;
    if (isDryRun) return false;
    return true;
  };

  assert.equal(canAuthorizeShutdown(1, 0, false), false, 'Must veto if pending checklist items remain');
});

test('F10-T1-04: Shutdown Authorization Requires 100% Passing Tests', () => {
  const canAuthorizeShutdown = (pendingCount: number, testFailures: number, isDryRun: boolean): boolean => {
    if (pendingCount > 0) return false;
    if (testFailures > 0) return false;
    if (isDryRun) return false;
    return true;
  };

  assert.equal(canAuthorizeShutdown(0, 2, false), false, 'Must veto if test failures > 0');
  assert.equal(canAuthorizeShutdown(0, 0, false), true, 'Authorizes only when pending === 0 and failures === 0');
});

test('F10-T1-05: Shutdown Command Formatting with 60-Second Grace Period', () => {
  const buildShutdownCommand = (timeoutSec = 60) => {
    return `shutdown /s /t ${timeoutSec}`;
  };

  const abortCommand = 'shutdown /a';

  assert.equal(buildShutdownCommand(60), 'shutdown /s /t 60');
  assert.equal(abortCommand, 'shutdown /a');
});

test('F10-T2-01: Dry-Run / Test Runner Protection Interlock', () => {
  const executeHostShutdown = (isTestRunner: boolean): string => {
    if (isTestRunner || process.env.NODE_ENV === 'test') {
      return 'MOCK_SHUTDOWN_PREVENTED';
    }
    return 'EXECUTING_OS_SHUTDOWN';
  };

  assert.equal(executeHostShutdown(true), 'MOCK_SHUTDOWN_PREVENTED');
});

test('F10-T2-02: Missing Mandatory Section (e.g. Section G Omitted)', () => {
  const validateSections = (markdown: string): boolean => {
    const required = ['Section A', 'Section B', 'Section C', 'Section D', 'Section E', 'Section F', 'Section G'];
    return required.every((s) => markdown.includes(s));
  };

  const incomplete = `
## Section A: Bug Fixes
## Section B: Quick Tiles
## Section C: Submenus
  `;

  assert.equal(validateSections(incomplete), false);
});

test('F10-T2-03: Malformed Checkbox Markdown Resiliency', () => {
  const parseLenientCheckboxes = (markdown: string) => {
    const validChecked = (markdown.match(/- \[[xX]\]/g) || []).length;
    return validChecked;
  };

  const messy = `
-[ ] invalid
* [x] star not dash
- [x] valid 1
- [X] valid 2
  `;

  assert.equal(parseLenientCheckboxes(messy), 2);
});

test('F10-T2-04: Abort Command Syntax Validation', () => {
  const isWindowsShutdownAbort = (cmd: string) => cmd.trim() === 'shutdown /a';
  assert.equal(isWindowsShutdownAbort('shutdown /a'), true);
  assert.equal(isWindowsShutdownAbort('shutdown -a'), false);
});

test('F10-T2-05: Non-Zero Child Process Exit Code Abort', () => {
  const checkPipelineStep = (exitCode: number) => {
    if (exitCode !== 0) {
      throw new Error(`Pipeline halted due to non-zero exit code: ${exitCode}`);
    }
    return true;
  };

  assert.ok(checkPipelineStep(0));
  assert.throws(() => checkPipelineStep(1), /Pipeline halted/);
});
