// Page tools: thin wrappers over pdf-lib (MIT), pdf.js (Apache-2.0) and fflate (MIT, zip files).
import { PDFDocument, degrees } from 'pdf-lib';
import { zipSync } from 'fflate';

export const loadPdf = (bytes) => PDFDocument.load(bytes, { ignoreEncryption: true });
export const isPdf = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
export const isImage = (f) => f.type.startsWith('image/');

export function rotatePage(doc, i) {
  const p = doc.getPage(i);
  p.setRotation(degrees((p.getRotation().angle + 90) % 360));
}

export function deletePage(doc, i) {
  if (doc.getPageCount() > 1) doc.removePage(i);
}

// order = old page indices in their new order
export function reorderPages(doc, order) {
  const pages = doc.getPages();
  for (let i = pages.length - 1; i >= 0; i--) doc.removePage(i);
  order.forEach((k) => doc.addPage(pages[k]));
}

// Fixes typed form values into the page so they can no longer be edited.
export function flattenForm(doc) {
  try {
    doc.getForm().flatten({ updateFieldAppearances: false }); // keep pdf.js' own appearance of the values
  } catch {
    doc.getForm().flatten();
  }
}

// Appends PDFs (all pages) and images (one page each, fitted to Letter size) to doc.
export async function appendFiles(doc, files) {
  for (const f of files) {
    const bytes = new Uint8Array(await f.arrayBuffer());
    if (isPdf(f)) {
      const src = await loadPdf(bytes);
      (await doc.copyPages(src, src.getPageIndices())).forEach((p) => doc.addPage(p));
    } else if (isImage(f)) {
      const img = f.type === 'image/jpeg' ? await doc.embedJpg(bytes)
        : f.type === 'image/png' ? await doc.embedPng(bytes)
        : await doc.embedPng(await toPng(f)); // webp, gif, bmp… → PNG via the browser
      const [W, H] = img.width > img.height ? [792, 612] : [612, 792];
      const s = Math.min(W / img.width, H / img.height);
      const page = doc.addPage([img.width * s, img.height * s]);
      page.drawImage(img, { x: 0, y: 0, width: img.width * s, height: img.height * s });
    }
  }
}

async function toPng(file) {
  const bmp = await createImageBitmap(file);
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  c.getContext('2d').drawImage(bmp, 0, 0);
  return new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
}

export async function extractPages(bytes, indices) {
  const src = await loadPdf(bytes);
  const out = await PDFDocument.create();
  (await out.copyPages(src, indices)).forEach((p) => out.addPage(p));
  return out.save();
}

// One PDF per page, zipped. base = file name without .pdf
export async function splitToZip(bytes, base) {
  const src = await loadPdf(bytes);
  const files = {};
  for (const i of src.getPageIndices()) files[`${base} - page ${i + 1}.pdf`] = [await extractPages(bytes, [i]), { level: 0 }];
  return zipSync(files);
}

// Renders every page with pdf.js to PNG (2× = 144 dpi), zipped when there is more than one page.
export async function pagesToPngs(pdfjsLib, bytes, base) {
  const task = pdfjsLib.getDocument({ data: bytes });
  const doc = await task.promise;
  const files = {};
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const viewport = page.getViewport({ scale: 2 });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      // 'print' renders in one go (no animation frames), so it also finishes in a background tab
      await page.render({ canvasContext: canvas.getContext('2d'), viewport, intent: 'print', background: '#fff' }).promise;
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
      files[`${base} - page ${n}.png`] = [new Uint8Array(await blob.arrayBuffer()), { level: 0 }];
    }
  } finally {
    await task.destroy();
  }
  const names = Object.keys(files);
  return names.length === 1
    ? { bytes: files[names[0]][0], name: names[0], type: 'image/png' }
    : { bytes: zipSync(files), name: `${base} - images.zip`, type: 'application/zip' };
}
