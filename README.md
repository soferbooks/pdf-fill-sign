# PDF Fill & Sign

A small installable web app (PWA) for filling out PDF forms and signing them. All processing happens in
your browser; the PDF is never uploaded anywhere.

Built on open-source libraries, with only a thin layer of glue code (`src/main.js`, `src/pagetools.js`):

| Library | Licence | Used for |
|---|---|---|
| [pdf.js](https://github.com/mozilla/pdf.js) (`pdfjs-dist`) | Apache-2.0 | Showing the PDF, typing into its form fields, saving the field values |
| [pdf-lib](https://github.com/Hopding/pdf-lib) | MIT | Adding signatures, initials, text, dates and check marks to the saved PDF |
| [signature_pad](https://github.com/szimek/signature_pad) | MIT | Drawing signatures |
| [SortableJS](https://github.com/SortableJS/Sortable) | MIT | Dragging page thumbnails to reorder |
| [fflate](https://github.com/101arrowz/fflate) | MIT | Zipping split pages and page images |
| [tesseract.js](https://github.com/naptha/tesseract.js) | Apache-2.0 | OCR (English, Hebrew) to make scanned pages searchable |

## Run it

```powershell
npm install
npm run dev
```

Then open http://localhost:5173.

## Connect it to Chrome

1. Open the app in Chrome and click the **Install** icon in the address bar (or ⋮ → Cast, save and share → Install).
2. Because the app says it opens PDFs (the `file_handlers` entry in `public/manifest.webmanifest`), Chrome and
   Windows list it as an app that can open `.pdf` files. Choose it from Chrome's PDF "edit with / open with"
   app list, or right-click a PDF in File Explorer → **Open with** → **PDF Fill & Sign**.
3. The first time a PDF is opened this way, Chrome asks whether the app may open the file. Allow it.

An installed app that runs from `localhost` only works while `npm run dev` is running. To use it all the
time, host the `dist/` folder (`npm run build`) on any HTTPS static host, such as GitHub Pages or Netlify,
and install it from there.

## Using it

- **Form fields:** click and type.
- **✍️ Signature / Initials:** draw, type or upload a signature the first time. It is remembered on this
  device. Shift-click the button to make a new one.
- **Text / Date / Check:** click the button, then click on the page where you want it.
- **Open PDF** with several PDFs or images selected combines them into one PDF.
- **📄 Pages:** rotate or delete a page, drag to reorder, add more PDFs or images, download ticked pages,
  split into one PDF per page, save pages as PNG images, flatten the form, or **make text searchable (OCR)** in English, Hebrew, or both. Pages that already have text are skipped; the first run downloads the language data. **↶ Undo** reverses a page change.
- Drag an item to move it, drag its blue corner to resize it, and click ✕ to remove it. Press Esc to cancel
  a tool.
- **Download signed PDF** saves `<name> - signed.pdf`.

This is a simple electronic signature: an image of your signature placed on the page. It is not a
certificate-based digital signature.
