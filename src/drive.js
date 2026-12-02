// Google Drive "Open with" integration.
// Google sends the user to our Open URL with ?state={"ids":[...],"action":"open","userId":"..."}.
// We sign in with Google Identity Services (drive.file scope = only files the user opens with this app),
// download the PDF through the Drive REST API, and save the signed copy back to Drive.
// Two Google Cloud projects use this same site: the private greatneckkollel.org app (default) and the public
// Marketplace app, whose Drive "Open URL" adds ?app=public. Each project has its own OAuth client ID, and
// drive.file access only covers files opened through the project that owns the client ID.
const CLIENT_ID = new URLSearchParams(location.search).get('app') === 'public'
  ? import.meta.env.VITE_GOOGLE_CLIENT_ID_PUBLIC
  : import.meta.env.VITE_GOOGLE_CLIENT_ID;
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const API = 'https://www.googleapis.com/drive/v3/files';

let token = null;
let source = null; // { id, name, parents }

export function driveState() {
  const raw = new URLSearchParams(location.search).get('state');
  if (!raw) return null;
  try {
    const s = JSON.parse(raw);
    return s.action === 'open' && s.ids?.length ? s : null;
  } catch {
    return null;
  }
}

function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not load Google sign-in'));
    document.head.appendChild(s);
  });
}

async function getToken(loginHint) {
  if (token && token.expires > Date.now() + 60000) return token.value;
  if (!CLIENT_ID) throw new Error('Google client ID is not configured (VITE_GOOGLE_CLIENT_ID).');
  await loadGis();
  return new Promise((resolve, reject) => {
    const client = google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID,
      scope: SCOPE,
      login_hint: loginHint,
      callback: (r) => {
        if (r.error) return reject(new Error(r.error_description || r.error));
        token = { value: r.access_token, expires: Date.now() + r.expires_in * 1000 };
        resolve(token.value);
      },
      error_callback: (e) => reject(new Error(e.message || e.type || 'Sign-in was cancelled')),
    });
    client.requestAccessToken({ prompt: '' });
  });
}

async function api(url, opts = {}) {
  const t = await getToken(source?.userId);
  const r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + t } });
  if (!r.ok) throw new Error(`Google Drive error ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r;
}

// Must be called from a click (the sign-in popup needs a user gesture).
export async function openFromDrive(state) {
  await getToken(state.userId);
  const id = state.ids[0];
  source = { id, userId: state.userId };
  const meta = await (await api(`${API}/${id}?fields=name,parents,mimeType&supportsAllDrives=true`)).json();
  Object.assign(source, meta);
  const bytes = new Uint8Array(await (await api(`${API}/${id}?alt=media&supportsAllDrives=true`)).arrayBuffer());
  return { bytes, name: meta.name };
}

export const openedFromDrive = () => !!source;

// Saves a new file next to the original (never overwrites it). Returns the new file's web link.
export async function saveToDrive(bytes, name) {
  const upload = async (parents) => {
    const boundary = 'fillsign' + Math.random().toString(36).slice(2);
    const meta = { name, mimeType: 'application/pdf', ...(parents ? { parents } : {}) };
    const body = new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
      `--${boundary}\r\nContent-Type: application/pdf\r\n\r\n`,
      bytes,
      `\r\n--${boundary}--`,
    ]);
    const r = await api(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink',
      { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body }
    );
    return r.json();
  };
  try {
    return (await upload(source?.parents)).webViewLink;
  } catch (e) {
    // No permission for the original's folder (e.g. a file shared with you) → save to My Drive instead.
    if (source?.parents) return (await upload(null)).webViewLink;
    throw e;
  }
}
