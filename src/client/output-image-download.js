// Download the exact response bytes. CORS remains authoritative for remote URLs;
// callers receive an error instead of a new tab that only looks like a download.
export async function downloadOriginalImage(source, filename, {
  fetch: fetchImpl = globalThis.fetch,
  document: documentImpl = globalThis.document,
  url: urlImpl = globalThis.URL,
  schedule = globalThis.setTimeout,
} = {}) {
  if (!source || !['local', 'remote'].includes(source.kind) || typeof source.src !== 'string') {
    throw new Error('Image download source unavailable');
  }
  if (typeof fetchImpl !== 'function') throw new Error('Image download unavailable');
  const response = await fetchImpl(source.src, {
    credentials: source.kind === 'remote' ? 'omit' : 'same-origin',
  });
  if (!response?.ok || typeof response.blob !== 'function') throw new Error('Image download failed');
  const blob = await response.blob();
  if (!documentImpl?.body || typeof documentImpl.createElement !== 'function'
    || typeof urlImpl?.createObjectURL !== 'function' || typeof urlImpl?.revokeObjectURL !== 'function') {
    throw new Error('Image saving unavailable');
  }
  const objectUrl = urlImpl.createObjectURL(blob);
  let anchor;
  try {
    anchor = documentImpl.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.hidden = true;
    documentImpl.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor?.remove();
    // Let the browser consume the object URL before releasing the only reference.
    schedule(() => urlImpl.revokeObjectURL(objectUrl), 0);
  }
  return blob;
}
