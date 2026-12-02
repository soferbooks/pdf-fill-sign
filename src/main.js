// Thin glue over open-source libraries:
//   pdf.js (Mozilla, Apache-2.0)      – renders the PDF and its fillable form fields, saves typed values
//   pdf-lib (MIT)                     – stamps signatures / text / dates / checks onto the saved PDF
//   signature_pad (MIT)               – draws signatures
//   SortableJS (MIT)                  – drag-to-reorder page thumbnails
//   fflate (MIT)                      – zips split pages / page images (see pagetools.js)
import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { EventBus, PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';
import 'pdfjs-dist/web/pdf_viewer.css';
import { PDFDocument, StandardFonts, rgb, degrees } from 'pdf-lib';
import SignaturePad from 'signature_pad';
import Sortable from 'sortablejs';
import * as pt from './pagetools.js';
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
const history = [];          // PDF bytes before each page change, for Undo
async function openBytes(bytes, name, keepHistory) {
  if (!keepHistory) history.length = 0;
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
  $('btnUndo').hidden = !history.length;
  if (!$('sidebar').hidden) renderThumbs();
}
// One PDF opens as is; several files, or images, are combined into one new PDF.
async function openFiles(list) {
  const files = [...list].filter((f) => pt.isPdf(f) || pt.isImage(f));
  if (!files.length) return;
  if (files.length === 1 && pt.isPdf(files[0])) return openBytes(new Uint8Array(await files[0].arrayBuffer()), files[0].name);
  const doc = await PDFDocument.create();
  await pt.appendFiles(doc, files);
  openBytes(await doc.save(), files[0].name.replace(/\.[^.]+$/, '') + (files.length > 1 ? ' - combined' : '') + '.pdf');
}
let gotoPage = 0;
eventBus.on('pagesinit', () => {
  viewer.currentScaleValue = 'page-width';
  if (gotoPage) viewer.currentPageNumber = Math.min(gotoPage, pdfDoc.numPages);
  gotoPage = 0;
});

$('fileInput').addEventListener('change', (e) => { openFiles(e.target.files); e.target.value = ''; });
container.addEventListener('dragover', (e) => e.preventDefault());
container.addEventListener('drop', (e) => {
  e.preventDefault();
  openFiles(e.dataTransfer.files);
});

// Installed-app entry point: Chrome / OS "Open with" hands files to us via the File Handling API.
if ('launchQueue' in window) {
  window.launchQueue.setConsumer(async (params) => {
    if (params.files?.length) openFiles(await Promise.all(params.files.map((h) => h.getFile())));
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
    if (!items.length) return base;
    // 2) pdf-lib stamps our overlays on top
    const out = await pt.loadPdf(base);
    const font = await out.embedFont(StandardFonts.Helvetica);
    const zapf = await out.embedFont(StandardFonts.ZapfDingbats);
    const pages = out.getPages();
    for (const it of items) {
      const page = pages[it.pageNumber - 1];
      const vp = viewer.getPageView(it.pageNumber - 1).viewport;
      const s = vp.scale;
      // convert on-screen points (top-left origin) to PDF user space with pdf.js' own viewport transform;
      // anchor at the item's bottom-left and turn it with the page, so it stays upright on rotated pages
      const pdfPt = (x, y) => vp.convertToPdfPoint(x * s, y * s);
      const rotate = degrees(vp.rotation);
      if (it.kind === 'image') {
        const bytes = await fetch(it.url).then((r) => r.arrayBuffer());
        const img = it.url.startsWith('data:image/jp') ? await out.embedJpg(bytes) : await out.embedPng(bytes);
        const [px, py] = pdfPt(it.x, it.y + it.h);
        page.drawImage(img, { x: px, y: py, width: it.w, height: it.h, rotate });
      } else {
        const text = it.text().trim();
        if (!text) continue;
        const isCheck = text === '✔';
        const lines = text.split('\n');
        lines.forEach((line, i) => {
          const [px, py] = pdfPt(it.x + 2, it.y + it.fontSize * (i + 1) + 1);
          page.drawText(isCheck ? '4' : line, { // '4' is the ✔ glyph in ZapfDingbats
            x: px,
            y: py,
            rotate,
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

function download(bytes, name = signedName(), type = 'application/pdf') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

async function withBusy(btn, label, fn) {
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = label;
  try { await fn(); } catch (err) { console.error(err); alert('Something went wrong: ' + err.message); }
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

// ---------- pages panel: rotate, delete, reorder, merge, extract, split, images, flatten ----------
const baseName = () => fileName.replace(/\.pdf$/i, '');

// Applies a pdf-lib change to the current PDF (with everything filled in and placed so far) and reopens it.
async function changePages(fn) {
  const before = await buildSignedPdf();
  const doc = await pt.loadPdf(before);
  await fn(doc);
  const after = await doc.save();
  history.push(before.slice());
  gotoPage = viewer.currentPageNumber;
  await openBytes(after, fileName, true);
}

$('btnUndo').onclick = () => {
  if (!history.length) return;
  gotoPage = viewer.currentPageNumber;
  openBytes(history.pop(), fileName, true);
};

$('btnPages').onclick = () => {
  const show = $('sidebar').hidden;
  $('sidebar').hidden = !show;
  document.body.classList.toggle('with-sidebar', show);
  $('btnPages').classList.toggle('pressed', show);
  viewer.currentScaleValue = 'page-width';
  if (show) renderThumbs();
};

let thumbsJob = 0;
async function renderThumbs() {
  const job = ++thumbsJob;
  const box = $('thumbs');
  box.textContent = '';
  // all thumbnails (and their buttons) appear at once; the pictures fill in one by one
  const canvases = [];
  for (let n = 1; n <= pdfDoc.numPages; n++) {
    const el = document.createElement('div');
    el.className = 'thumb';
    el.dataset.index = n - 1;
    const canvas = document.createElement('canvas');
    canvas.title = 'Go to page ' + n;
    canvas.onclick = () => (viewer.currentPageNumber = n);
    el.append(canvas);
    el.insertAdjacentHTML('beforeend', `<div class="thumb-bar"><label><input type="checkbox"> ${n}</label>
      <span><button data-act="rotate" title="Rotate">↻</button><button data-act="delete" title="Delete page">🗑</button></span></div>`);
    box.append(el);
    canvases.push(canvas);
  }
  for (let n = 1; n <= canvases.length; n++) {
    const page = await pdfDoc.getPage(n);
    if (job !== thumbsJob) return; // a newer document replaced this one
    const viewport = page.getViewport({ scale: 280 / page.getViewport({ scale: 1 }).width });
    const canvas = canvases[n - 1];
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    try {
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    } catch {
      return; // the document was replaced while drawing
    }
  }
}

$('thumbs').addEventListener('click', (e) => {
  const act = e.target.dataset.act;
  if (!act) return;
  const i = +e.target.closest('.thumb').dataset.index;
  if (act === 'delete' && pdfDoc.numPages === 1) return;
  changePages((doc) => (act === 'rotate' ? pt.rotatePage(doc, i) : pt.deletePage(doc, i)));
});

Sortable.create($('thumbs'), {
  animation: 150,
  filter: 'button, input, label',
  preventOnFilter: false,
  onEnd: ({ oldIndex, newIndex }) => {
    if (oldIndex === newIndex) return;
    const order = [...$('thumbs').children].map((t) => +t.dataset.index);
    changePages((doc) => pt.reorderPages(doc, order));
  },
});

const ticked = () => [...$('thumbs').querySelectorAll('.thumb')]
  .filter((t) => t.querySelector('input').checked)
  .map((t) => +t.dataset.index);

$('addInput').addEventListener('change', (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (files.length) changePages((doc) => pt.appendFiles(doc, files));
});
$('btnExtract').onclick = () => withBusy($('btnExtract'), 'Working…', async () => {
  const sel = ticked();
  if (!sel.length) return void ($('hint').textContent = 'Tick the pages you want to extract first.');
  download(await pt.extractPages(await buildSignedPdf(), sel), `${baseName()} - pages ${sel.map((i) => i + 1).join(',')}.pdf`);
});
$('btnSplit').onclick = () => withBusy($('btnSplit'), 'Working…', async () =>
  download(await pt.splitToZip(await buildSignedPdf(), baseName()), `${baseName()} - pages.zip`, 'application/zip'));
$('btnImages').onclick = () => withBusy($('btnImages'), 'Working…', async () => {
  const r = await pt.pagesToPngs(pdfjsLib, await buildSignedPdf(), baseName());
  download(r.bytes, r.name, r.type);
});
$('btnOcr').onclick = () => withBusy($('btnOcr'), 'Reading…', async () => {
  let read = 0;
  await changePages(async (doc) => {
    read = await pt.ocrPdf(pdfjsLib, doc, $('ocrLang').value, (n, total) =>
      ($('hint').textContent = `Reading page ${n} of ${total}… (the first run downloads the language data)`));
  });
  $('hint').textContent = read ? `Done: ${read} page(s) read. You can now search (Ctrl+F), select and copy the text.` : 'Every page already has text, so nothing needed reading.';
});
$('btnFlatten').onclick = () => withBusy($('btnFlatten'), 'Working…', () => changePages(pt.flattenForm));

if ('serviceWorker' in navigator && location.hostname !== 'localhost') {
  navigator.serviceWorker.register('./sw.js');
}

