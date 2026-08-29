# Phone CRM

A mobile-first, fully offline CRM for tracking leads, orders and customer
relationships from your phone. There is no backend, no account, and no
server anywhere in this project — every record lives in your browser's
IndexedDB, on your device, and stays there unless you export it yourself.

Built as a static site (plain HTML/CSS/JS) so it can be opened directly
from disk or hosted for free on GitHub Pages, and installed as a PWA on a
phone's home screen.

---

## Features

- **100% offline data** — all CRM records are stored in IndexedDB in the
  browser. Nothing is sent anywhere.
- **No backend** — no API server, no database server, just static files.
- **Installable PWA** — add to home screen on Android/iOS/desktop, works
  offline after the first load via a service worker.
- **Multiple profiles** — separate customer lists per business/profile,
  switch instantly, each profile's data is isolated.
- **Dashboard & analytics** — summary cards plus lead funnel, order
  pipeline and revenue-by-stage charts (Chart.js).
- **Kanban board** — drag customer cards between lead stages
  (Cold → Warm → Hot) or order stages (New Order → … → Order Complete)
  using touch-friendly pointer-based drag-and-drop.
- **Search & filters** — search by name/phone/email/company/tag, plus
  quick filter tabs: All, Leads, Orders, Completed, Reminders.
- **Call history** — log every call with outcome and notes, per customer.
- **Reminders** — set a reminder date/time per customer; the app checks
  every minute while open and can fire a native browser notification.
- **WhatsApp quick-open** — one tap opens a `wa.me` chat with the
  customer's number pre-filled.
- **PDF invoices** — generate and download a client-side PDF invoice per
  customer/order (jsPDF), no server round-trip.
- **Export / import backup** — download all data as a single JSON file,
  and restore it later (merge or replace) — your own manual, portable
  backup.
- **Dark mode** — toggle from the top bar or Settings, preference is
  saved in `localStorage`.

---

## Running it locally

No build step, no npm install required.

1. Download/clone this folder.
2. Open `index.html` directly in a browser, **or** serve it with any
   static file server (recommended, since some browsers restrict
   IndexedDB/service workers on the `file://` origin):

   ```bash
   # Option A — Python
   python3 -m http.server 8080

   # Option B — Node
   npx serve .
   ```
3. Visit `http://localhost:8080` and the app loads.

The first load needs an internet connection once, to fetch the Google
Fonts, Chart.js and jsPDF files from their CDNs. The service worker then
caches those files, so every subsequent load — including with airplane
mode on — works fully offline.

---

## Deploying to GitHub Pages

1. Create a new GitHub repository and push this folder's contents to the
   `main` branch (the files must sit at the repo root, or in `/docs` if
   you prefer that layout).
2. In the repository, go to **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to "Deploy from a
   branch", choose `main` and `/ (root)` (or `/docs`), then **Save**.
4. GitHub gives you a URL like `https://<username>.github.io/<repo>/`.
   Open it — the app should load, and the manifest/service worker will
   register against that path automatically (all paths in this project
   are relative, so it works whether the site is at the domain root or
   in a subfolder).
5. On a phone, open that URL in Chrome/Safari and use "Add to Home
   Screen" (or the install prompt) to install it as an app.

No further configuration is needed — there are no environment variables,
API keys, or server config.

---

## File structure

```
index.html        App shell markup: top bar, dashboard, customer list,
                   kanban board, settings, bottom navigation.
styles.css         All styling — layout, dark/light theme variables,
                   kanban, cards, modals, forms.
app.js             All application logic: state, rendering, CRUD,
                   kanban drag-and-drop, charts, PDF export, reminders,
                   WhatsApp links, import/export, theming.
db.js              IndexedDB data layer (profiles + customers stores),
                   exposed as `window.DB`. No network calls.
manifest.json      PWA manifest (name, icons, colors, display mode).
sw.js              Service worker: precaches the app shell and caches
                   CDN assets (fonts, Chart.js, jsPDF) for offline use.
icons/             Generated app icons (192px, 512px, maskable 512px).
README.md          This file.
```

---

## Data model

Every customer record stored in IndexedDB looks like this:

```js
{
  id: "cust_...",
  profileId: "profile_...",
  name: "",
  phone: "",
  email: "",
  company: "",
  leadStatus: "cold" | "warm" | "hot",
  orderStatus: "new" | "payment_pending" | "in_production" |
               "production_complete" | "shipped" | "complete",
  amount: 0,
  notes: "",
  followUpDate: 1732900000000 | null,
  tags: ["wholesale", "urgent"],
  callHistory: [
    { id: "call_...", date: 1732900000000, outcome: "answered", note: "" }
  ],
  reminderDate: 1732900000000 | null,
  reminderDone: false,
  createdAt: 1732800000000,
  updatedAt: 1732900000000
}
```

Pipeline stages used across the app:

- **Lead stages:** Cold lead → Warm lead → Hot lead
- **Order stages:** New Order → Payment Pending → In Production →
  Production Complete → Shipped → Order Complete

The **Leads** filter tab shows customers still at `orderStatus: "new"`
(not yet converted into a paying order). **Orders** shows everything
in-progress between new and complete. **Completed** shows
`orderStatus: "complete"`. **Reminders** shows anyone with an open
(not-yet-done) reminder.

---

## Notes, limitations & customization

- **Notifications are foreground-only.** Because there's no server or
  push service, reminder notifications only fire while the app/tab is
  open (checked every 60 seconds). This is a deliberate trade-off of the
  "no backend" requirement — true background push needs a server.
- **Currency & locale** default to `INR` / `en-IN`. Change the `CURRENCY`
  and `LOCALE` constants near the top of `app.js` to your own (e.g.
  `USD` / `en-US`) if needed.
- **Backups are manual and yours.** Use Settings → Export backup
  regularly; the JSON file is the only copy outside the browser's
  storage. Clearing site data/browser storage will delete everything not
  backed up.
- **Multiple devices don't sync.** Since there's no backend, each
  device/browser has its own independent IndexedDB. Use export/import to
  move data between devices manually.
- **First load needs the internet once** to fetch Google Fonts,
  Chart.js and jsPDF from their CDNs; after that the service worker
  serves them from cache offline. If you need a zero-network-ever setup,
  download those libraries and swap the `<script>`/`<link>` tags in
  `index.html` to local copies.
