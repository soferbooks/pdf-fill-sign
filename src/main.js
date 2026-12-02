// Thin glue over open-source libraries:
//   pdf.js (Mozilla, Apache-2.0)      – renders the PDF and its fillable form fields, saves typed values
//   pdf-lib (MIT)                     – stamps signatures / text / dates / checks onto the saved PDF
//   signature_pad (MIT)               – draws signatures
import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { EventBus, PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';
import 'pdfjs-dist/web/pdf_viewer.css';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import SignaturePad from 'signature_pad';
import './style.css';
import { driveState, openFromDrive, openedFromDrive, saveToDrive } from './drive.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

const $ = (id) => document.getElementById(id);
const container = $('viewerContainer');
const eventBus = new EventBus();
const linkService = new PDFLinkService({ eventBus });
const viewer = new PDFViewer({
  container,
  viewer: $('viewer'),
  eventBus,
  linkService,
  annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS, // live, typeable AcroForm fields
});
linkService.setViewer(viewer);

let pdfDoc = null;
let loadingTask = null;
let fileName = 'document.pdf';
let placing = null;          // tool waiting for a click: {kind, ...}
const items = [];            // overlay items we will stamp with pdf-lib

// ---------- loading ----------
async function openBytes(bytes, name) {
  fileName = name || 'document.pdf';
  $('fileName').textContent = fileName;
  items.splice(0).forEach((it) => it.el.remove());
  if (loadingTask) await loadingTask.destroy();
  loadingTask = pdfjsLib.getDocument({ data: bytes });
  pdfDoc = await loadingTask.promise;
  viewer.setDocument(pdfDoc);
  linkService.setDocument(pdfDoc);
  $('empty').hidden = true;
  document.querySelectorAll('.toolbar button').forEach((b) => (b.disabled = false));
}
async function openFile(file) {
  openBytes(new Uint8Array(await file.arrayBuffer()), file.name);
}
eventBus.on('pagesinit', () => (viewer.currentScaleValue = 'page-width'));

$('fileInput').addEventListener('change', (e) => e.target.files[0] && openFile(e.target.files[0]));
container.addEventListener('dragover', (e) => e.preventDefault());
container.addEventListener('drop', (e) => {
  e.preventDefault();
  const f = [...e.dataTransfer.files].find((f) => f.type === 'application/pdf' || f.name.endsWith('.pdf'));
  if (f) openFile(f);
});

// Installed-app entry point: Chrome / OS "Open with" hands files to us via the File Handling API.
if ('launchQueue' in window) {
  window.launchQueue.setConsumer(async (params) => {
    if (params.files?.length) openFile(await params.files[0].getFile());
  });
}
// Also support ?url=https://… for opening a PDF by link.
const qUrl = new URLSearchParams(location.search).get('url');
if (qUrl) {
  fetch(qUrl).then((r) => r.arrayBuffer()).then((b) => openBytes(new Uint8Array(b), decodeURIComponent(qUrl.split('/').pop().split('?')[0])));
}

// Google Drive "Open with" entry point (also used by Chrome's PDF viewer app list).
const dState = driveState();
if (dState) {
  $('empty').innerHTML = '<h2>Open your PDF from Google Drive</h2><p>Sign in so this app can open the file you chose.</p>';
  const go = document.createElement('button');
  go.className = 'btn primary';
  go.textContent = 'Continue with Google';
  go.style.pointerEvents = 'auto';
  go.onclick = async () => {
    go.disabled = true;
    go.textContent = 'Opening…';
    try {
      const { bytes, name } = await openFromDrive(dState);
      await openBytes(bytes, name);
      $('btnSave').textContent = 'Save to Drive';
      $('btnDownload').hidden = false;
    } catch (err) {
      go.disabled = false;
      go.textContent = 'Try again';
      alert(err.message);
    }
  };
  $('empty').appendChild(go);
}

$('zoomIn').onclick = () => (viewer.currentScale = Math.min(viewer.currentScale * 1.2, 5));
$('zoomOut').onclick = () => (viewer.currentScale = Math.max(viewer.currentScale / 1.2, 0.3));

// ---------- signature capture ----------
const sigPad = new SignaturePad($('sigCanvas'), { penColor: '#0b2a6b', minWidth: 1, maxWidth: 3 });
$('sigClear').onclick = () => sigPad.clear();
let sigTab = 'draw';
let uploadedSig = null;
document.querySelectorAll('.tab').forEach((t) =>
  t.addEventListener('click', () => {
    sigTab = t.dataset.tab;
    document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
    document.querySelectorAll('.panel').forEach((p) => (p.hidden = p.dataset.panel !== sigTab));
  })
);
$('sigTyped').addEventListener('input', (e) => ($('sigTypedPreview').textContent = e.target.value));
$('sigUpload').addEventListener('change', (e) => {
  const f = e.target.files[0];
  if (!f) return;
  const r = new FileReader();
  r.onload = () => (uploadedSig = r.result);
  r.readAsDataURL(f);
});

function typedToPng(text) {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  const font = '64px "Dancing Script", "Segoe Script", "Brush Script MT", cursive';
  ctx.font = font;
  c.width = Math.ceil(ctx.measureText(text).width) + 20;
  c.height = 100;
  ctx.font = font;
  ctx.fillStyle = '#0b2a6b';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 10, 52);
  return c.toDataURL('image/png');
}

function askSignature(kind) {
  return new Promise((resolve) => {
    const dlg = $('sigDialog');
    $('sigTitle').textContent = kind === 'initials' ? 'Your initials' : 'Your signature';
    sigPad.clear();
    $('sigTyped').value = '';
    $('sigTypedPreview').textContent = '';
    uploadedSig = null;
    dlg.showModal();
    // signature_pad needs the canvas sized to its displayed size
    const cv = $('sigCanvas');
    const ratio = Math.max(window.devicePixelRatio || 1, 1);
    cv.width = cv.offsetWidth * ratio;
    cv.height = cv.offsetHeight * ratio;
    cv.getContext('2d').scale(ratio, ratio);
    sigPad.clear();
    dlg.addEventListener('close', function onClose() {
      dlg.removeEventListener('close', onClose);
      if (dlg.returnValue !== 'ok') return resolve(null);
      let url = null;
      if (sigTab === 'draw' && !sigPad.isEmpty()) url = trimCanvas(sigPad.toDataURL('image/png'));
      if (sigTab === 'type' && $('sigTyped').value.trim()) url = typedToPng($('sigTyped').value.trim());
      if (sigTab === 'upload') url = uploadedSig;
      if (url && $('sigRemember').checked) try { localStorage.setItem('sig:' + kind, url); } catch {}
      resolve(url);
    });
  });
}

// crop transparent margins from the drawn signature so it sits tightly in its box
function trimCanvas(dataUrl) {
  const src = $('sigCanvas');
  const ctx = src.getContext('2d');
  const { width: w, height: h } = src;
  const d = ctx.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3]) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 <= x0) return dataUrl;
  const out = document.createElement('canvas');
  out.width = x1 - x0 + 8; out.height = y1 - y0 + 8;
  out.getContext('2d').drawImage(src, x0 - 4, y0 - 4, out.width, out.height, 0, 0, out.width, out.height);
  return out.toDataURL('image/png');
}

async function getSignature(kind, forceNew) {
  let saved = null;
  try { saved = localStorage.getItem('sig:' + kind); } catch {}
  if (saved && !forceNew) return saved;
  return askSignature(kind);
}

// ---------- placing overlay items ----------
function setTool(tool, btn) {
  placing = tool;
  document.querySelectorAll('.toolbar .btn').forEach((b) => b.classList.remove('armed'));
  if (btn) btn.classList.add('armed');
  container.classList.toggle('placing', !!tool);
}

// Clicking the active tool's button again turns it off.
const toggledOff = (btn) => {
  if (!btn.classList.contains('armed')) return false;
  setTool(null);
  return true;
};

async function armSignature(kind, btn, e) {
  if (!e.shiftKey && toggledOff(btn)) return;
  const url = await getSignature(kind, e.shiftKey);
  if (url) setTool({ kind: 'image', url, w: kind === 'initials' ? 70 : 180 }, btn);
}
$('btnSign').onclick = (e) => armSignature('signature', $('btnSign'), e);
$('btnInitials').onclick = (e) => armSignature('initials', $('btnInitials'), e);
$('btnText').onclick = () => toggledOff($('btnText')) || setTool({ kind: 'text', text: '' }, $('btnText'));
$('btnDate').onclick = () => toggledOff($('btnDate')) || setTool({ kind: 'text', text: new Date().toLocaleDateString() }, $('btnDate'));
$('btnCheck').onclick = () => toggledOff($('btnCheck')) || setTool({ kind: 'text', text: '✔', check: true }, $('btnCheck'));
document.addEventListener('keydown', (e) => e.key === 'Escape' && setTool(null));

// While a tool is active, stop pdf.js's text-selection layer from grabbing focus on mousedown,
// so the new box can take focus (otherwise every box after the first can't be typed into).
container.addEventListener('mousedown', (e) => {
  if (placing && e.target.closest('.page') && !e.target.closest('.ov-item, input, textarea, select, button, .annotationLayer a')) e.preventDefault();
}, true);

container.addEventListener('click', (e) => {
  if (!placing) return;
  const pageEl = e.target.closest('.page');
  if (!pageEl) return;
  // clicks on an existing box or on one of the PDF's own form fields keep their normal behaviour
  if (e.target.closest('.ov-item, input, textarea, select, button, .annotationLayer a')) return;
  e.preventDefault();
  const r = pageEl.getBoundingClientRect();
  const k = pageScale(+pageEl.dataset.pageNumber);
  // positions are stored in PDF points (top-left origin) so they survive zooming
  addItem(pageEl, { ...placing, x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k });
  // the tool stays active, so the next click on an empty spot adds another one (Esc or its button turns it off)
}, true);

function addItem(pageEl, t) {
  const el = document.createElement('div');
  el.className = 'ov-item';
  const item = { pageNumber: +pageEl.dataset.pageNumber, kind: t.kind, el, x: t.x, y: t.y };
  if (t.kind === 'image') {
    t = { ...t, w: t.w * 0.75 };
    const img = new Image();
    img.src = t.url;
    item.url = t.url;
    img.onload = () => {
      item.w = t.w; item.h = (t.w * img.naturalHeight) / img.naturalWidth;
      item.x -= item.w / 2; item.y -= item.h / 2;
      layout(item);
    };
    el.appendChild(img);
  } else {
    const input = document.createElement('div');
    input.contentEditable = 'plaintext-only';
    input.className = 'ov-text';
    input.textContent = t.text;
    item.text = () => input.innerText;
    item.fontSize = t.check ? 16 : 12;
    input.style.fontSize = 'calc(var(--s) * ' + item.fontSize + 'px)';
    el.appendChild(input);
    item.y -= item.fontSize * 0.7;
    // an empty text box is removed when you click away from it
    input.addEventListener('blur', () => {
      if (!input.innerText.trim() && items.includes(item)) { el.remove(); items.splice(items.indexOf(item), 1); }
    });
    item.focusNew = () => { input.focus(); document.getSelection().selectAllChildren(input); };
  }
  const del = document.createElement('button');
  del.className = 'ov-del';
  del.textContent = '✕';
  del.onclick = (ev) => { ev.stopPropagation(); el.remove(); items.splice(items.indexOf(item), 1); };
  el.appendChild(del);
  if (t.kind === 'image') {
    const h = document.createElement('div');
    h.className = 'ov-resize';
    el.appendChild(h);
    drag(h, item, true);
  }
  drag(el, item, false);
  pageEl.appendChild(el);
  items.push(item);
  layout(item);
  item.focusNew?.(); // focus right away (the element is in the page now) so typing goes into the new box
}

// CSS pixels per PDF point for a page (zoom × 96/72), straight from pdf.js
const pageScale = (n) => viewer.getPageView(n - 1).viewport.scale;

function layout(item) {
  const s = pageScale(item.pageNumber);
  const st = item.el.style;
  st.setProperty('--s', s);
  st.left = item.x * s + 'px';
  st.top = item.y * s + 'px';
  if (item.w) { st.width = item.w * s + 'px'; st.height = item.h * s + 'px'; }
}

function drag(handle, item, resize) {
  handle.addEventListener('pointerdown', (e) => {
    if (e.target.classList.contains('ov-del')) return;
    if (!resize && e.target.isContentEditable && document.activeElement === e.target) return;
    if (!resize && e.target.classList.contains('ov-resize')) return;
    e.stopPropagation();
    const s = pageScale(item.pageNumber), sx = e.clientX, sy = e.clientY;
    const o = { x: item.x, y: item.y, w: item.w, h: item.h };
    let moved = false;
    const move = (ev) => {
      const dx = (ev.clientX - sx) / s, dy = (ev.clientY - sy) / s;
      if (Math.abs(dx) + Math.abs(dy) > 2) moved = true;
      if (resize) { item.w = Math.max(15, o.w + dx); item.h = (item.w * o.h) / o.w; }
      else { item.x = o.x + dx; item.y = o.y + dy; }
      layout(item);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      // a click without dragging on a text box focuses it for editing
      if (!moved && item.kind === 'text') item.el.querySelector('.ov-text').focus();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    if (!resize && item.kind === 'text' && document.activeElement !== e.target) e.preventDefault();
  });
}

// keep overlay items attached when pdf.js re-renders pages (zoom etc.)
eventBus.on('pagerendered', ({ pageNumber, source }) => {
  items.filter((it) => it.pageNumber === pageNumber).forEach((it) => {
    if (!source.div.contains(it.el)) source.div.appendChild(it.el);
    layout(it);
  });
});
eventBus.on('scalechanging', () => items.forEach(layout));

// ---------- saving ----------
async function buildSignedPdf() {
    // 1) pdf.js writes the typed form-field values into the PDF
    const base = pdfDoc.annotationStorage.size ? await pdfDoc.saveDocument() : await pdfDoc.getData();
    // 2) pdf-lib stamps our overlays on top
    const out = await PDFDocument.load(base);
    const font = await out.embedFont(StandardFonts.Helvetica);
    const zapf = await out.embedFont(StandardFonts.ZapfDingbats);
    const pages = out.getPages();
    for (const it of items) {
      const page = pages[it.pageNumber - 1];
      const vp = viewer.getPageView(it.pageNumber - 1).viewport;
      const s = vp.scale;
      // convert from on-screen (top-left origin) to PDF user space using pdf.js' own viewport transform
      const [px, py] = vp.convertToPdfPoint(it.x * s, it.y * s);
      if (it.kind === 'image') {
        const bytes = await fetch(it.url).then((r) => r.arrayBuffer());
        const img = it.url.startsWith('data:image/jp') ? await out.embedJpg(bytes) : await out.embedPng(bytes);
        page.drawImage(img, { x: px, y: py - it.h, width: it.w, height: it.h });
      } else {
        const text = it.text().trim();
        if (!text) continue;
        const isCheck = text === '✔';
        const lines = text.split('\n');
        lines.forEach((line, i) => {
          page.drawText(isCheck ? '4' : line, { // '4' is the ✔ glyph in ZapfDingbats
            x: px + 2,
            y: py - it.fontSize * (i + 1) - 1,
            size: it.fontSize,
            font: isCheck ? zapf : font,
            color: rgb(0, 0, 0),
          });
        });
      }
    }
  return out.save();
}

const signedName = () => fileName.replace(/\.pdf$/i, '') + ' - signed.pdf';

function download(bytes) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  a.download = signedName();
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

async function withBusy(btn, label, fn) {
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = label;
  try { await fn(); } catch (err) { console.error(err); alert('Could not save: ' + err.message); }
  finally { btn.disabled = false; btn.textContent = old; }
}

$('btnDownload').onclick = () => withBusy($('btnDownload'), 'Saving…', async () => download(await buildSignedPdf()));
$('btnSave').onclick = () => withBusy($('btnSave'), 'Saving…', async () => {
  const bytes = await buildSignedPdf();
  if (!openedFromDrive()) return download(bytes);
  const link = await saveToDrive(bytes, signedName());
  // show the result in the hint bar instead of a blocking confirm() popup
  const hint = $('hint');
  hint.textContent = `Saved "${signedName()}" to Google Drive. `;
  const a = document.createElement('a');
  a.href = link;
  a.target = '_blank';
  a.rel = 'noopener';
  a.textContent = 'Open it in Drive';
  hint.appendChild(a);
  hint.classList.add('saved');
});

if ('serviceWorker' in navigator && location.hostname !== 'localhost') {
  navigator.serviceWorker.register('./sw.js');
}

