export const previewMediaTTL = 30_000;

function mediaBase(value) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error('Invalid preview media base URL');
  url.pathname = url.pathname.replace(/\/$/, '') + '/';
  return url;
}

function readMedia(manifest, id, base, includePrevious = true) {
  if (manifest?.version !== 1 || manifest.id !== id || !/^[a-f0-9]{64}$/i.test(manifest.inputHash) ||
      !['mp4', 'webm'].includes(manifest.format)) throw new Error('Invalid preview manifest');
  const prefix = `previews/${id}/${manifest.inputHash}/`;
  const asset = (name, extension) => {
    const value = manifest.assets?.[name];
    const file = name === 'video' ? 'preview' : name;
    if (typeof value !== 'string' || !value.startsWith(prefix) ||
        !new RegExp(`^${file}-(?:[0-9]+-[0-9]+-)?[a-f0-9]+\\.${extension}$`, 'i').test(value.slice(prefix.length)))
      throw new Error('Invalid preview asset path');
    return new URL(value, base).href;
  };
  const dimension = name => {
    const value = manifest.settings?.[name];
    return Number.isFinite(value) && value > 0 ? value : undefined;
  };
  let previous = null;
  if (includePrevious && manifest.previous) {
    try { previous = readMedia(manifest.previous, id, base, false); } catch { /* Previous media is optional. */ }
  }
  return {
    poster: asset('poster', 'png'), video: asset('video', manifest.format),
    width: dimension('width'), height: dimension('height'), previous,
  };
}

/** Short-lived manifest cache; failed refreshes retain the last valid publication. */
export function createPreviewMediaResolver({ fetcher = globalThis.fetch, now = Date.now } = {}) {
  const cache = new Map();
  const configuredBase = import.meta.env?.VITE_PREVIEW_MEDIA_BASE_URL || import.meta.env?.PREVIEW_MEDIA_BASE_URL;
  return async (id, baseURL = configuredBase) => {
    let base;
    try {
      if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id)) return null;
      base = mediaBase(baseURL);
    } catch { return null; }
    const url = new URL(`previews/${id}/manifest.json`, base).href;
    let entry = cache.get(url);
    if (!entry) {
      entry = { media: null, expires: 0, pending: null };
      cache.set(url, entry);
    }
    if (entry.pending) return entry.pending;
    if (now() < entry.expires) return entry.media;
    entry.pending = (async () => {
      await Promise.resolve();
      try {
        const response = await fetcher(url, { cache: 'no-cache', signal: AbortSignal.timeout(10_000) });
        if (!response.ok) throw new Error('Preview manifest unavailable');
        entry.media = readMedia(await response.json(), id, base);
      } catch { /* Keep the previous successful manifest during outages or incomplete publication. */ }
      finally {
        entry.expires = now() + previewMediaTTL;
        entry.pending = null;
      }
      return entry.media;
    })();
    return entry.pending;
  };
}

export const resolvePreviewMedia = createPreviewMediaResolver();

/** Refresh only visible surfaces, including when returning to an open tab. */
export function observePreviewMedia(element, id, onMedia, onVisibility = () => {}) {
  let visible = false, active = false, disposed = false;
  const refresh = async () => {
    const next = visible && !document.hidden;
    if (next !== active) {
      active = next;
      onVisibility(active);
    }
    if (!active) return;
    const media = await resolvePreviewMedia(id);
    if (!disposed) onMedia(media);
  };
  const observer = new IntersectionObserver(entries => {
    visible = entries[0].isIntersecting;
    refresh();
  }, { threshold: 0.1 });
  observer.observe(element);
  const timer = setInterval(refresh, previewMediaTTL);
  document.addEventListener('visibilitychange', refresh);
  return () => {
    disposed = true;
    observer.disconnect();
    clearInterval(timer);
    document.removeEventListener('visibilitychange', refresh);
  };
}
