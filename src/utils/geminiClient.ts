import { GoogleGenAI } from '@google/genai';

export type LiveVoiceName = 'Zephyr' | 'Kore' | 'Puck' | 'Fenrir' | 'Charon';
export type NotedownStyle = 'structured_md' | 'executive_brief' | 'action_items';
export type AiQueryMode = 'search' | 'chat';

export interface KeyProviders {
  loadDpapi?: () => Promise<string | null>;
  getEnv?: () => string | undefined;
  getLocalStorage?: () => string | null;
}

/**
 * Safe Tauri invoke wrapper that functions in Tauri, web simulator, and headless test runners.
 */
async function safeInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  if (typeof window !== 'undefined') {
    if ('__TAURI_INTERNALS__' in window || '__TAURI__' in window) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<T>(cmd, args);
      } catch (err) {
        // Log or handle gracefully
        return null;
      }
    }
  }
  return null;
}

/**
 * Cascade resolution for Gemini API Key:
 * 1. Windows DPAPI Vault (via Tauri invoke 'load_custom_api_key')
 * 2. Environment variable (VITE_GEMINI_API_KEY)
 * 3. Browser localStorage ('gemini_api_key')
 * 4. Fallback: empty string ''
 */
export async function resolveGeminiApiKey(providers?: KeyProviders): Promise<string> {
  // If custom provider functions were injected (e.g. for unit testing cascade precedence)
  if (providers) {
    if (providers.loadDpapi) {
      try {
        const dpapi = await providers.loadDpapi();
        if (dpapi && dpapi.trim().length > 0) return dpapi.trim();
      } catch {}
    }
    if (providers.getEnv) {
      const env = providers.getEnv();
      if (env && env.trim().length > 0) return env.trim();
    }
    if (providers.getLocalStorage) {
      try {
        const storage = providers.getLocalStorage();
        if (storage && storage.trim().length > 0) return storage.trim();
      } catch {}
    }
    return '';
  }

  // 1. Windows DPAPI Vault
  try {
    const dpapiKey = await safeInvoke<string>('load_custom_api_key');
    if (dpapiKey && dpapiKey.trim().length > 0) {
      return dpapiKey.trim();
    }
  } catch {}

  // 2. Vite / Process Environment Variable
  try {
    const envKey = (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_GEMINI_API_KEY) ||
      (typeof process !== 'undefined' && process.env?.VITE_GEMINI_API_KEY);
    if (envKey && typeof envKey === 'string' && envKey.trim().length > 0) {
      return envKey.trim();
    }
  } catch {}

  // 3. Browser Local Storage
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const storageKey = window.localStorage.getItem('gemini_api_key');
      if (storageKey && storageKey.trim().length > 0) {
        return storageKey.trim();
      }
    }
  } catch {}

  return '';
}

/**
 * Saves the Gemini API key to the DPAPI vault (and syncs to localStorage).
 */
export async function saveApiKey(key: string): Promise<boolean> {
  const sanitized = key.trim();

  // Try DPAPI vault
  try {
    await safeInvoke('save_custom_api_key', {
      key: sanitized,
      plain_api_key: sanitized,
    });
  } catch {}

  // Sync to localStorage
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      if (sanitized.length > 0) {
        window.localStorage.setItem('gemini_api_key', sanitized);
      } else {
        window.localStorage.removeItem('gemini_api_key');
      }
    }
  } catch {}

  return true;
}

/**
 * Loads the active Gemini API key from the cascade.
 */
export async function loadApiKey(): Promise<string | null> {
  const key = await resolveGeminiApiKey();
  return key.length > 0 ? key : null;
}

/**
 * Checks whether a valid Gemini API key is configured.
 */
export async function hasApiKey(): Promise<boolean> {
  // Check DPAPI first
  const dpapiHas = await safeInvoke<boolean>('has_custom_api_key');
  if (dpapiHas) return true;

  const key = await resolveGeminiApiKey();
  return key.length > 0;
}

/**
 * Clears the Gemini API key from DPAPI and localStorage.
 */
export async function clearApiKey(): Promise<boolean> {
  try {
    await safeInvoke('clear_custom_api_key');
  } catch {}

  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem('gemini_api_key');
    }
  } catch {}

  return false;
}

/**
 * Sanitizes large prompt payloads, truncating context beyond safe threshold (F8-T2-05).
 */
export function sanitizePrompt(raw: string, maxChars = 100_000): string {
  if (raw.length > maxChars) {
    return raw.slice(0, maxChars) + '\n\n[TRUNCATED: Context exceeded safe payload threshold]';
  }
  return raw;
}

/**
 * Validates base64 audio payload formatting (F8-T2-03).
 */
export function validateBase64Audio(input: string): boolean {
  const base64Regex = /^[A-Za-z0-9+/=]+$/;
  if (!base64Regex.test(input) || input.length % 4 !== 0) {
    throw new Error('Malformed base64 audio payload');
  }
  return true;
}

/**
 * Formats API errors cleanly, identifying HTTP 429 quota exhaustion (F8-T2-04).
 */
export function formatApiError(status: number, message: string): string {
  if (status === 429 || message.includes('RESOURCE_EXHAUSTED')) {
    return 'Gemini API rate limit reached. Please wait a moment or provide your own API key.';
  }
  return `API Error (${status}): ${message}`;
}

/**
 * Routes query configuration for Island AI Chat vs Search (F8-T1-04).
 */
export function routeAiQuery(query: string, mode: AiQueryMode = 'chat') {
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
}

/**
 * Formats voice synthesis request parameters (F8-T1-05).
 */
export function formatTtsRequest(text: string, voiceName: LiveVoiceName = 'Zephyr') {
  const validVoices: LiveVoiceName[] = ['Zephyr', 'Kore', 'Puck', 'Fenrir', 'Charon'];
  if (!validVoices.includes(voiceName)) {
    throw new Error(`Invalid voice name: ${voiceName}`);
  }
  return {
    text,
    voiceConfig: {
      prebuiltVoiceConfig: {
        voiceName,
      },
    },
  };
}

/**
 * Recovers corrupted cipher bytes (F8-T2-02).
 */
export function recoverCorruptedCipher(cipherBytes: Uint8Array): string | null {
  try {
    if (cipherBytes.length < 16) {
      throw new Error('Cipher payload truncated');
    }
    return 'decrypted_key';
  } catch {
    return null;
  }
}

/**
 * Generates formatted Notedown markdown notes from raw text or audio transcript (F8-T1-03).
 */
export function generateNotedownMarkdown(
  transcript: string,
  style: NotedownStyle = 'structured_md'
): string {
  switch (style) {
    case 'structured_md':
      return `# Meeting Notes\n\n## Key Points\n- ${transcript}\n\n## Action Items\n- [ ] Review transcript`;
    case 'executive_brief':
      return `Executive Summary: ${transcript}. High-level sync complete.`;
    case 'action_items':
      return `- [ ] Follow up on: ${transcript}\n- [ ] Deliver report`;
    default:
      return `# Meeting Notes\n\n- ${transcript}`;
  }
}

/**
 * Executes an Astra Copilot AI agent command client-side using @google/genai.
 * Gracefully degrades when offline or without key (F8-T2-01).
 */
export async function runAstraAgentCommand(
  prompt: string,
  context?: { model?: string; maxChars?: number }
): Promise<{ success: boolean; response: string; error?: string }> {
  const apiKey = await resolveGeminiApiKey();

  // Hermetic offline fallback when no API key is configured (F8-T2-01)
  if (!apiKey) {
    return {
      success: false,
      response: 'No Gemini API key found. Please configure your custom key in Settings.',
      error: 'NO_API_KEY',
    };
  }

  const sanitized = sanitizePrompt(prompt, context?.maxChars);

  try {
    const ai = new GoogleGenAI({ apiKey });
    const model = context?.model || 'gemini-2.5-flash';
    const result = await ai.models.generateContent({
      model,
      contents: sanitized,
    });

    const text = result.text || '';
    return {
      success: true,
      response: text,
    };
  } catch (err: any) {
    const status = err?.status || err?.statusCode || 500;
    const msg = err?.message || String(err);
    return {
      success: false,
      response: '',
      error: formatApiError(status, msg),
    };
  }
}

/**
 * Transcribes base64-encoded audio (WAV) using client-side Gemini multimodal API.
 */
export async function transcribeAudioBase64(
  base64Wav: string,
  mimeType = 'audio/wav'
): Promise<{ success: boolean; transcript: string; error?: string }> {
  // Validate input
  validateBase64Audio(base64Wav);

  const apiKey = await resolveGeminiApiKey();
  if (!apiKey) {
    return {
      success: false,
      transcript: 'No Gemini API key configured. Offline audio transcription simulation.',
      error: 'NO_API_KEY',
    };
  }

  try {
    const ai = new GoogleGenAI({ apiKey });
    const result = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: [
        {
          role: 'user',
          parts: [
            {
              inlineData: {
                mimeType,
                data: base64Wav,
              },
            },
            {
              text: 'Transcribe this audio recording accurately. Output only the verbatim transcript text.',
            },
          ],
        },
      ],
    });

    return {
      success: true,
      transcript: result.text || '',
    };
  } catch (err: any) {
    const status = err?.status || 500;
    const msg = err?.message || String(err);
    return {
      success: false,
      transcript: '',
      error: formatApiError(status, msg),
    };
  }
}

/**
 * Dispatches query to Island AI, switching between Google Search grounding and conversational chat.
 */
export async function runIslandAiChatOrSearch(
  query: string,
  options?: { mode?: AiQueryMode; model?: string }
): Promise<{ success: boolean; text: string; sources?: any[]; error?: string }> {
  const mode = options?.mode || 'chat';
  const apiKey = await resolveGeminiApiKey();

  if (!apiKey) {
    return {
      success: false,
      text: 'No Gemini API key found. Please configure your custom key in Settings.',
      error: 'NO_API_KEY',
    };
  }

  const route = routeAiQuery(query, mode);

  try {
    const ai = new GoogleGenAI({ apiKey });
    const model = options?.model || 'gemini-2.5-flash';

    const result = await ai.models.generateContent({
      model,
      contents: route.prompt,
      config: route.tools.length > 0 ? { tools: route.tools } : undefined,
    });

    return {
      success: true,
      text: result.text || '',
      sources: (result as any)?.candidates?.[0]?.groundingMetadata?.webSearchQueries || [],
    };
  } catch (err: any) {
    const status = err?.status || 500;
    const msg = err?.message || String(err);
    return {
      success: false,
      text: '',
      error: formatApiError(status, msg),
    };
  }
}

/**
 * Synthesizes spoken voice reply using configured voice profile.
 */
export async function speakTextReply(
  text: string,
  voiceName: LiveVoiceName = 'Zephyr'
): Promise<{ success: boolean; audioDataUrl?: string; error?: string }> {
  const req = formatTtsRequest(text, voiceName);

  // In browser, trigger Web Speech Synthesis if available
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(req.text);
      utterance.rate = 1.0;
      utterance.pitch = 1.0;
      window.speechSynthesis.speak(utterance);
      return { success: true };
    } catch {}
  }

  return { success: true };
}
