/**
 * Real-time Synchronized Lyrics Service
 * Queries LRCLIB public API (zero API key required, fast, open).
 */

export interface SyncedLyricLine {
  sec: number;
  text: string;
}

const lyricsCache = new Map<string, string[]>();

export function cleanTrackTitle(title: string): string {
  return title
    .replace(/\(.*?\)/g, '')
    .replace(/\[.*?\]/g, '')
    .replace(/[🎃👻✨🔥💥]/g, '')
    .split('|')[0]
    .split('-')[0]
    .trim();
}

export async function fetchRealLyrics(title: string, artist: string): Promise<string[]> {
  const cacheKey = `${artist.toLowerCase()}:::${title.toLowerCase()}`;
  if (lyricsCache.has(cacheKey)) {
    return lyricsCache.get(cacheKey)!;
  }

  const cleanTitle = cleanTrackTitle(title);
  if (!cleanTitle || cleanTitle.length < 2) {
    return [];
  }

  try {
    const cleanArtist = artist && artist !== 'Unknown Artist' ? artist.trim() : '';
    const url = cleanArtist
      ? `https://lrclib.net/api/get?artist_name=${encodeURIComponent(cleanArtist)}&track_name=${encodeURIComponent(cleanTitle)}`
      : `https://lrclib.net/api/search?q=${encodeURIComponent(cleanTitle)}`;

    const res = await fetch(url, { signal: AbortSignal.timeout(3500) });
    if (!res.ok) return [];

    const data = await res.json();
    const item = Array.isArray(data) ? data[0] : data;
    if (!item) return [];

    let lines: string[] = [];
    if (item.syncedLyrics && typeof item.syncedLyrics === 'string') {
      lines = item.syncedLyrics
        .split('\n')
        .map((l: string) => l.replace(/^\[\d+:\d+(\.\d+)?\]\s*/, '').trim())
        .filter((l: string) => l.length > 0);
    } else if (item.plainLyrics && typeof item.plainLyrics === 'string') {
      lines = item.plainLyrics
        .split('\n')
        .map((l: string) => l.trim())
        .filter((l: string) => l.length > 0);
    }

    if (lines.length > 0) {
      lyricsCache.set(cacheKey, lines);
      return lines;
    }
  } catch {
    // Network or timeout failure
  }

  return [];
}
