# Putting PDF Fill & Sign in the "Open with" app list

The app list in Chrome's PDF viewer, and its "look for more apps" link, come from **Google Drive apps** in the
Google Workspace Marketplace. To appear there, the app needs three things:

1. **Hosting** on a public HTTPS address. This guide uses GitHub Pages:
   `https://soferbooks.github.io/pdf-fill-sign/`
2. **A Google Cloud project** with the Drive API and the Workspace Marketplace SDK set up.
3. **A Marketplace listing.** If your Google account belongs to a Google Workspace organisation, publish it as a
   **Private** app for your organisation only. Google doesn't review private apps, so it is available right away.
   A Public listing goes through Google's review, which can take weeks.

You do steps 2 and 3 yourself in the Google Cloud Console, signed in with the Google account you'll use the app with.

---

## Step 1: Host the app

The app is already written to work at any address. Claude can do this step with your OK: create the public
GitHub repo `pdf-fill-sign` and run `npm run deploy`, which publishes the `dist/` folder to GitHub Pages. You
redeploy once more after Step 2 so the build includes your client ID.

## Step 2: Google Cloud project

1. Go to https://console.cloud.google.com/ → project picker → **New project**, and name it `PDF Fill & Sign`.
2. **APIs & Services → Library**: enable **Google Drive API** and **Google Workspace Marketplace SDK**.
3. **APIs & Services → OAuth consent screen** (also called "Google Auth Platform"):
   - User type: **Internal** if you're on a Workspace account (no Google verification needed). Otherwise use
     External.
   - App name `PDF Fill & Sign`, support email, logo `public/icons/icon-128.png`.
   - Privacy policy: `https://soferbooks.github.io/pdf-fill-sign/privacy.html`
   - Authorised domain: `soferbooks.github.io` (or just `github.io` if it asks for the top-level domain).
   - Scopes: `.../auth/drive.file` and `.../auth/drive.install`
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Type: **Web application**
   - Authorised JavaScript origins: `https://soferbooks.github.io` and `http://localhost:5173`
   - Copy the **Client ID**.
5. In this project folder, copy `.env.example` to `.env` and paste the ID:
   `VITE_GOOGLE_CLIENT_ID=1234-abc.apps.googleusercontent.com`
   (A client ID is not a secret, but `.env` stays out of git anyway.)
6. Note the **project number** from the project dashboard. Drive needs it in the next step.

## Step 3: Drive integration and Marketplace listing

1. **APIs & Services → Google Drive API → Drive UI integration** tab:
   - Application name / descriptions: `PDF Fill & Sign`, "Fill out PDF forms and sign them."
   - Icons: upload from `public/icons/` (16, 32, 48, 96, 128, 256).
   - **Open URL**: `https://soferbooks.github.io/pdf-fill-sign/`
   - **Default MIME types**: `application/pdf`
   - **Default file extensions**: `pdf`
   - Leave "Creating files" and "Import" off. Save.
2. **Google Workspace Marketplace SDK → App configuration**:
   - App visibility: **Private** (your organisation only) if available.
   - Installation settings: **Individual + Admin install**.
   - App integration: tick **Drive app**.
   - OAuth scopes: `https://www.googleapis.com/auth/drive.file`, `https://www.googleapis.com/auth/drive.install`
   - Developer links: support/terms/privacy URL = `https://soferbooks.github.io/pdf-fill-sign/privacy.html`
3. **Marketplace SDK → Store listing**: category Productivity, icons 32×32 and 128×128 from `public/icons/`,
   a card banner (220×140), at least one screenshot (1280×800), and the privacy URL. Click **Publish**.
4. Install it: search "PDF Fill & Sign" from the Marketplace link in Chrome's PDF viewer app list, or in Drive
   (⚙ → Apps → **Get add-ons**). Click **Install** and allow access.
5. Open any PDF → "Open with" / edit-with-apps → **PDF Fill & Sign** → **Continue with Google** → fill and
   sign → **Save to Drive** (it saves `<name> - signed.pdf` next to the original and never overwrites it).

## How it works (code)

- `src/drive.js` reads Drive's `?state={"ids":[...],"action":"open"}` link, signs in with Google Identity
  Services, downloads the file, and uploads the signed copy.
- `src/main.js` handles the PDF itself, using pdf.js, pdf-lib and signature_pad.
