# Budget Tracker — Maintainer Guide

## Stack

- **Frontend**: plain HTML/CSS/JS, native ES modules, no build step. Chart.js v4 vendored in `client/vendor/`.
- **Backend**: Express 5 + better-sqlite3. App routes in `routes/api.js`, bank sync in `routes/bank.js`. No other runtime dependencies — the Enable Banking JWT is signed with Node's `crypto`.
- **Database**: SQLite (WAL mode), single file at `data/budget.db`, bind-mounted into the container from the absolute host path in `DATA_DIR` (a required stack variable — the compose file has no default, so a missing value fails the deploy rather than mounting the wrong folder).
- **Deployment**: a Portainer stack deployed from this git repository (Portainer clones the repo on the server and builds the Dockerfile — no registry, no CI), exposed over the tailnet via `tailscale serve` (HTTPS, required for PWA install). Tailscale stays the perimeter; inside it, server-side sessions decide who sees which household.

## Repository layout

```
budget-tracker/
├── client/
│   ├── index.html
│   ├── manifest.webmanifest, sw.js       — PWA manifest + network-first service worker
│   ├── css/                              — tokens.css, base.css, components.css, views.css
│   ├── icons/
│   ├── vendor/chart.umd.min.js
│   └── js/
│       ├── app.js                        — entry point / tab composition
│       ├── store.js                      — app state
│       ├── api.js                        — all server calls
│       ├── derive.js                     — memoized derived data (filters, chart data, stats)
│       ├── dom.js                        — DOM helpers + inline SVG icon set
│       ├── i18n.js                       — EN/FR strings
│       └── views/                        — one module per screen (dashboard, transactions,
│                                            savings, joint-split, filters, category-manager,
│                                            rules-panel, batch-edit-modal, header,
│                                            bank-sync)
├── server/
│   ├── src/
│   │   ├── index.js                      — process entry: env, DB, listen
│   │   ├── app.js                        — Express app factory (security headers, routers, static)
│   │   ├── db.js                         — SQLite connection/init + idempotent migrations
│   │   ├── schema.sql
│   │   ├── enablebanking.js              — Enable Banking client (RS256 JWT, AIS endpoints)
│   │   ├── bank-sync.js                  — bank row mapping + per-account sync
│   │   ├── auth/                         — passwords, tokens, cookies, sessions, users, workspaces
│   │   ├── middleware/auth.js            — requireSession: session cookie + CSRF, sets req.user
│   │   └── routes/
│   │       ├── api.js                    — ~25 REST endpoints, scoped to the household
│   │       ├── auth.js                   — /api/auth/* (login, activate, me, logout, logout-all)
│   │       └── bank.js                   — /api/bank/* (link, callback, sync, mapping, unlink)
│   ├── scripts/create-user.js            — the only way an account is made (CLI)
│   ├── test/                             — node:test suites (`npm test`); helpers.js signs in
│   ├── tools/dev-harness.mjs             — fake provider + the app, for clicking through bank sync
│   └── package.json
├── shared/                               — pure ESM, imported by both Node and the browser
│   ├── categorize.js                     — rule-based categorization engine
│   ├── csv.js                            — CSV import/export helpers
│   └── dates.js
├── Dockerfile, docker-compose.yml, backup.sh, .dockerignore
└── docs/
    ├── WORKFLOW.md      — how we work together
    ├── MAINTAINER.md    — this file (architecture + gotchas)
    ├── V2-SETUP.md       — deploy, backups, security model
    ├── BACKLOG.md       — pending items
    ├── FEEDBACK.md      — items pending user test/confirmation
    ├── DONE.md          — completed archive
    └── Bugs.md          — confirmed bugs
```

## Branch strategy

| Branch | Purpose |
| --- | --- |
| `master` | Stable, smoke-tested releases |
| `feature/*` | Feature branches — merge to `master` after smoke test |

All work happens on feature branches. Merge to `master` only after the smoke test below.

## Dev setup

```bash
cd server && npm install && cd ..
node server/src/index.js
# open http://localhost:3000
```

A fresh `data/budget.db` is created automatically and seeded with a `default` account. See `docs/V2-SETUP.md` for the full Docker/Tailscale deploy.

## Architecture

### State model

`client/js/store.js` holds app state; `client/js/app.js` wires up the tabs and re-renders views on state change. Each screen is its own module under `client/js/views/`. All server communication goes through `client/js/api.js`.

- **Confirmations** use `confirmDialog()` in `client/js/dom.js` (a promise-based, theme-styled modal that mirrors `toast()`), never `window.confirm`. It appends to `document.body` so it survives the render loop; callers `await` it and pass already-translated labels (`confirmLabel`/`cancelLabel`, `danger` for destructive actions).
- **Adding a transaction** uses a client-only draft: the ＋ button sets `creatingTx` and renders a blank edit row; the server row is created only on Save (`save-new-tx`), so Cancel creates nothing. Editing an existing transaction is separate (`editingId`) and only patches on Save.

### Header layout

One flex row: `.app-title` (wallet + name), `.account-switcher`, then the settings `.dropdown`. Three things about it are load-bearing and none are obvious from reading the rules:

- **`.app-title` is `flex: 0 0 auto` — it never shrinks.** When the row runs out of width the account pill gives way instead. That is a deliberate priority call, not an oversight: the app name is fixed branding, while the account name is user data that is also readable in full in the dropdown. Making the title shrinkable would cut the app name short on a narrow phone.
- **The width cap lives on `.account-switcher`, not on `.account-btn`.** Flex shrinking applies to the flex item; with the `max-width` on the button, the button keeps its content width and rides over the settings gear below 390px.
- **The account menu is anchored to the header, not to its own button.** `.account-switcher .dropdown` is `position: static`, so the absolutely positioned menu resolves against `.app-header` (sticky counts as positioned) and drops centred beneath the whole header. A menu hanging from `left: 0` of a centred button runs off the right edge of a phone.

The pill is centred **between the name and the gear** via `margin: 0 auto`, not on the viewport. A `1fr auto 1fr` grid would viewport-centre it, but equal side columns leave roughly 46px for the pill at phone width once a visible wallet and a legible name have taken theirs — the layout was tried that way and reverted. The visible consequence is that on a wide desktop the pill sits right of the true centre, because the title is much wider than the gear.

`.app-header` sits at `z-index: 40`, above the tab bar's 35: the header's dropdowns are its children and inherit its stacking context, so a tall menu would otherwise slide under the bar.

### Navigation

The tab bar is `renderNav()` in `views/header.js`, appended after `<main>` by `app.js` — a sibling of the header rather than part of it, because it is `position: fixed` and only the render order says which one owns the bottom of the screen. `main` carries a `padding-bottom` of `--tabbar-h` plus the safe-area inset; the selection bar and the toast are offset by the same token. **Changing `--tabbar-h` moves all four**, which is the reason the height is a token and not a number in the rule.

Nav glyphs are a separate export (`navIcons`, 22px) from the 18px `icons` set — a tab bar reads by its glyph first. Both draw with `stroke="currentColor"`, so `.tab-btn.active { color: var(--accent) }` is the whole of the active state and it follows a theme change for free.

### Theming

Two attributes on `<html>`: `data-theme` (`light`/`dark`) and `data-accent`. `applyTheme()` in `views/header.js` sets both and is the only writer — called once at boot from `app.js` and again from the two settings actions.

`tokens.css` holds one block per accent, overriding `--accent`, `--accent-strong` and `--accent-soft`. **Order in that file is load-bearing**: `:root[data-theme]` and `:root[data-accent]` have equal specificity, so the accent blocks must come after the dark block to win in light mode; the `[data-theme="dark"][data-accent]` pairs outrank both and can sit anywhere after them. `indigo` is the default and deliberately has no block — it is what `:root` already says, so an unset preference costs nothing.

`applyTheme` also writes the *resolved* `--accent` into the `theme-color` meta. That only reaches the status bar in a browser **tab** (Android cannot resolve a CSS variable, so the computed value has to be pushed back after the attribute changes). Since a Chrome update around 2026-09, an installed (standalone) PWA takes its status bar from the manifest `theme_color` alone (static, snapshotted at install) and ignores runtime meta changes, so the bar cannot follow the accent — it is the fixed manifest indigo. See the WORKFLOW constraints entry, which records the two fixes that looked right and were not.

The chart palette (`--chart-1…8`) is deliberately **not** derived from the accent: a series colour is data, and following a per-device preference would make one chart mean different things on two phones.

### Dashboard analysis

Below the month figures, `views/dashboard.js` draws four cards from one `analysis()` pass: spending per category per month over the range (6M/12M/All, ending at the stepper's month), built by `spendingByCategoryMonth()` with **no folding into Other** — the palette still greys categories past eight, but every one keeps its row, chip and drill-down.

- **Chips** set `ui.chartFocus` (at most four, in memory only). One focused category turns the trend into its bars; two to four into lines, where greyed categories are told apart by dash (the 6-4 dash is the average line's). The bars and the table grey out what is not focused instead of hiding it.
- **Averages leave out partial months** (`partialMonths()`): the month in progress, and a first month whose history starts after its 7th — a bank hands over 90 days, not whole months, so that month would read as a cheap one.
- **"Spending by Category"** compares the stepper's month with the up to six full months before it (tick = average). In the month in progress only an overspend shows a delta: being under average there is just the month not being over. **Fixed costs** are detected, not configured: present in each of at least three of those months with amounts within 10% — rent and subscriptions qualify, energy bills usually not. The note under the list names what the toggle hid.
- **"Where it went"** shades a cell against that category's own average (red above, blue below, nothing within ±15%), so a heavy month stands out whatever the category's size. A cell or a bar row opens Transactions filtered to that category and month. Under 480px the Avg column moves under the name so six months fit a 360px phone; wider ranges scroll, and the table opens on its newest months and keeps its scroll across re-renders (`whereFromRight`).

### Selection ticks

No native `input[type=checkbox]` anywhere in the app. `checkRow()` and `checkPill()` in `dom.js` render a drawn box with `role="checkbox"` + `aria-checked`, since the semantics are no longer carried by an input. The check glyph is always in the DOM and only changes colour — swapping it in and out would resize the box and shift the label beside it.

Consequence for handlers: these are `data-action` (click), not `data-action-change`, and there is no `el.checked` to read. Each action derives the current state and toggles it — `select-all` recomputes `allVisibleSelected` rather than trusting the DOM. The category dropdown lives inside `[data-keep-open]`, so ticking several categories in a row does not close it; the same is true of the accent swatches.

### Server

`server/src/routes/api.js` holds every REST endpoint: transactions (CRUD, batch ops, CSV import/export), rules, category create/rename/delete propagation, savings (incl. recurring deposits), and multi-account management. `server/src/schema.sql` is the source of truth for the DB schema. Dates are stored ISO (`YYYY-MM-DD`) in the DB and API, displayed `dd/mm/yy` client-side. Amounts: negative = spending, positive = income. Categories, category rules, savings accounts, the joint split and bank connections belong to the household; transactions belong to a budget account.

**Accounts and households.** Every `/api` route but `/api/health`, `/api/auth/login|activate` and `/api/bank/callback` sits behind `requireSession` (`middleware/auth.js`), which looks the session cookie up (`auth/session.js`: SHA-256 of the token, idle 14 d / absolute 90 d, `last_seen` slid at most every 5 min), checks the CSRF double-submit on writes, and sets `req.user` with its `workspaceId`. A workspace is a household; `workspace_members` holds one row per account (unique on `user_id`), and pairing a couple is a second member row. `workspace_id` sits on the top-level tables — `accounts`, `savings_accounts`, `bank_connections`, `category_rules` (unique per workspace and pattern), `custom_categories` (key: workspace and name) and `settings` (key: workspace and key) — and children reach theirs through the parent: transactions through `account_id` (`IN_WORKSPACE` in `api.js`), savings history and recurring rules through the savings account, bank accounts through their connection (`OWN_CONNECTION` in `bank.js`). Another household's id answers like a missing one (404, or nothing changed). The bank callback has no session check (the redirect may land in a browser without the cookie); the `state` of the link, created behind a login, carries the workspace. `bank_accounts.id` is the provider's hash and global, so linking an account another household holds skips it. Accounts are made only by `server/scripts/create-user.js`: pending, with a one-time activation code (stored hashed); the person sets the password on the login page. v8 of `migrate()` puts every existing row in the seeded `home` workspace, which the first `--admin` account takes; any other account gets a new workspace with an empty "Main Account". `db.js` seeds `'default'` in `home` at every boot, which is why that account cannot be deleted; a household's last account cannot be deleted either. Client side: `views/login.js` replaces the whole page while `state.signedOut`; `api.js` sends `X-CSRF-Token` on every write and calls `net.onSignedOut` on a 401 (except on `/auth/*`); logout and a login as a different person clear the `/api` entries from Cache Storage and the per-person `localStorage` keys, then reload.

**Categories** are global and not a first-class table of record — `categoryList()` in `api.js` derives them as the union of the categories used by transactions of **every** budget account plus the user-defined names in `custom_categories` (no owner), each with its transaction count across all accounts. This lets a brand-new category with zero transactions exist and be selectable. The list rides along on `GET /accounts/:id/data` as `categories` and is also `GET /categories`; the client re-reads it when the category manager opens, since its counts span accounts it does not hold. `client/js/derive.js` `categories()` unions it with the active account's transactions, so a name typed inline shows up before any reload. `POST /categories` adds one; `POST /categories/rename` and `/categories/delete` rewrite transactions in every account, rules, savings links and `custom_categories` in one transaction (rename uses `UPDATE OR REPLACE` so renaming onto an existing custom name merges; delete refuses a replacement equal to the category). CSV and bank imports guess against the global list. `POST /accounts/:id/autocategorize` ("Apply Rules to All" in the UI) re-applies every rule across **all** transactions, overwriting where a rule matches the description (rule patterns are matched as case-insensitive substrings — see `shared/categorize.js`).

**Savings** are global: `savings_accounts` has no owner, so deleting a budget account leaves them alone. `savingsPayload()` builds the whole Savings state (accounts, history, recurring; the *fed by* picker uses the global category list); it rides along on `GET /accounts/:id/data` so one request loads the app, and `GET /savings` returns it alone — the client re-reads it on entering the Savings tab, since transaction edits in any account move fed balances. Recurring savings deposits live in `savings_recurring` (amount + day 1–28); due deposits are applied lazily, for every savings account, whenever that payload is built, with multi-month catch-up, using deterministic history ids (`rec_<ruleId>_<date>`) so an occurrence can never apply twice.

A savings account may instead be **fed by a category** (`savings_accounts.category`): every budget account's transactions in that category are its movements — a debit is a deposit, a credit a withdrawal — and the stored `balance` is then the *opening* balance they add to. The derivation is server-side (`fedMovements()` / `fedNet()` in `api.js`). The API always speaks in the balance the user sees: responses return opening + net, and `POST /savings` / `PATCH /savings/:sid` store what they are sent minus the net, which is why a fed account may legitimately store a negative opening; a PATCH without `balance` keeps the shown one, so relinking re-derives the opening. Manual deposits, withdrawals and recurring rules answer 400 for a fed account and `applyDueRecurring` skips it. Category rename and delete reach every budget account, so a **rename carries the link** to the new name with all its movements, and a **delete** turns the account manual, folding the net into `balance` so the figure shown does not move. This is how a Revolut Pocket, which open banking does not expose, is tracked: its transfers appear in the main account, so a rule (or a manual re-categorisation) tags them and the account fills itself.

**Left out of income and spending.** Money moved between the household's own accounts (a transfer to the joint account, a top-up of a savings pocket) moves the balance but is neither income nor spending. Two things leave a category out: its `custom_categories.left_out` flag, toggled in Manage Categories through `POST /categories/left-out` (which creates the `custom_categories` row when the category only exists on transactions), and feeding a savings account, which is computed on the client from `savingsAccounts` and never stored. `categoryList()` returns the flag as `leftOut`. Rename carries it, and merging into an existing category keeps it if either one had it; delete drops it. The starter "Transfers" ("Virements" in French, `categoryManager.starterLeftOut`) is created flagged. On the client, `counts(state)` in `derive.js` is the one place that decides: it returns a predicate, false for a left-out transaction. `stats(rows, counted)` and `monthlyData(rows, counted)` skip those rows, so Net, In/Out (Dashboard month card and Transactions tiles) and Monthly Overview leave them out, and `stats` returns their signed sum as `moved` for the "Moved between accounts" line under the figures. `categoryPalette()` and `spendingByCategoryMonth()` skip them too, so the spending analysis (chips, bars, trend, table) never shows them. `accountBalance()` and the server's balances still add every transaction.

**Bank sync** (`routes/bank.js`, `bank-sync.js`, `enablebanking.js`) pulls transactions from banks through Enable Banking's account-information API, using its free restricted-production mode (only accounts linked in their Control Panel are readable). The feature is off unless `EB_APP_ID` and `EB_PRIVATE_KEY` are set; `GET /api/bank/status` reports `configured: false` and every other bank route answers 503. The flow: `POST /link` asks the provider for an authorisation URL (consent length capped at the bank's `maximum_consent_validity`, itself capped at 180 days) and remembers the user's choices under a random `state`; the bank sends the browser to `GET /callback`, which exchanges the code for a session, stores it, **runs the first sync right there** (Revolut only hands out full history in the first minutes after consent), and redirects to `/?bank=linked&…` which the client turns into a toast. `bank_connections` is one row per consent; `bank_accounts` is keyed by the provider's stable `identification_hash`, not the session-scoped `uid`, so renewing a consent re-points the existing rows and keeps their budget-account mapping and `synced_to` cursor — connections left with no accounts are deleted and their session revoked. Each sync fetches from `synced_to` minus seven days (late bookings), floored by the per-account `sync_from` cutover, keeps `BOOK` rows only, and hands the mapped rows to `importTransactions()`. **Dedup rule:** a bank row carries `external_id` (`<bank account id>:<entry_reference or transaction_id>`) and is a duplicate only if that id is already stored *or* its date|description|amount|type key matches a row with **no** external id (the CSV/manual era); two identical bank rows on one day therefore stay two rows. User-triggered syncs forward `Psu-Ip-Address`/`Psu-User-Agent` so the bank counts them as user-present, outside the PSD2 four-unattended-fetches-a-day cap. Provider failures surface as 502 with the provider's message; a failing account records `last_sync_status` and does not abort the others.

A bank account targets either `account_id` (transactions) or `savings_account_id` (balance + history), never both — `PATCH /api/bank/accounts/:id` clears one when the other is set. The savings path sets `savings_accounts.balance` from `GET /accounts/{uid}/balances` (closing booked, then closing available, then the rest — `pickBalance()`) and turns booked movements into `savings_history` rows with ids `bank_<external_id>` via `INSERT OR IGNORE`, so re-fetches are idempotent; it never adjusts the balance from those rows, the bank's figure wins. Switching to a new savings target resets `synced_to` so the history is fetched from the cutover. Accounts the bank flags `cash_account_type = SVGS` are stored unmapped at link time (`kind` column) rather than defaulting to the budget account. Re-mapping to another budget account moves the rows whose `external_id` starts with the bank account's id (`moved` in the response), guarded against a same-id row already present in the target. There is no server scheduler: the client's `autoSync()` (`client/js/views/bank-sync.js`) syncs each due account when the app starts or resumes, and decides what is due from `/bank/status`.

Schema changes that touch an existing table cannot live in `schema.sql` (it is `CREATE … IF NOT EXISTS` only): `db.js` `migrate()` adds missing columns via `PRAGMA table_info` and creates the partial unique index on `(account_id, external_id)`; every step is idempotent and `meta.schema_version` is informational. Removing a column that carries a foreign key needs a table rebuild — v3 (`dropSavingsOwner()`) dropped `savings_accounts.account_id` that way: create, copy, drop, rename, with `PRAGMA foreign_keys = OFF` set *outside* the transaction (it is a no-op inside one) and a `foreign_key_check` before commit. With foreign keys on, the `DROP TABLE` would have cascaded into `savings_history` / `savings_recurring` and nulled `bank_accounts.savings_account_id`. The v3 migration is not additive: code from before it fails on a migrated DB (its `schema.sql` indexes `savings_accounts(account_id)`), so a rollback means restoring a backup. v4 (`dropCategoryOwner()`) dropped `custom_categories.account_id` the same way, merging names several accounts had (earliest `created_at` kept); nothing references that table, so it runs with foreign keys on. It is not additive either — earlier code inserts `account_id` into it. v9 adds `custom_categories.left_out` after the v8 rebuild of that table; it is additive.

### Shared

`shared/categorize.js`, `shared/csv.js`, `shared/dates.js` are pure ESM modules imported by both the server (Node) and the client (browser) — one categorization/CSV/date implementation, no drift between import-time and display-time behavior.

### Tests

`cd server && npm test` runs the `node:test` suites in `server/test/` — no test dependencies. `test/helpers.js` starts the app with an admin `owner` signed in (`app.fetch` sends its cookies and CSRF header; `app.as(signIn(db, 'brother'))` another account's); `accounts.test.js` covers login, activation, lockout, CSRF, household isolation and the v8 migration. `enablebanking.test.js` checks the JWT (signature verified with the public key), key decoding and the HTTP client against a fake `fetch`; `bank-sync.test.js` checks the row mapping and then drives the real Express app on an ephemeral port against an in-process mock provider: link → callback → initial sync → idempotent resync → renewal → remap → unlink, plus provider outages. `node server/tools/dev-harness.mjs` starts the same kind of mock plus the app on :3055 with a throwaway DB and key, for clicking through the UI without a bank; it seeds three logins (`owner`, `partner` paired with it, `brother` on his own) whose password it prints.

### PWA

`client/sw.js` is a network-first service worker: reads fall back to cache when the server is unreachable; writes are never cached. Bump the `CACHE` constant on release. See the "Known technical constraints" section in `docs/WORKFLOW.md` for the failure mode when the server is down.

`client/icons/icon.svg` is the source of the app mark — the same wallet path as `icons.wallet`, white on the indigo tile. `icon-192.png` and `icon-512.png` are rasterised **from it**, so a change to the mark means regenerating both rather than editing them. There is no build step and no SVG rasteriser in the toolchain; headless Chrome is what generated the committed pair:

```sh
# from client/icons, with icon.svg alongside an <img src="icon.svg" width=N height=N> page
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless --disable-gpu \
  --default-background-color=00000000 --screenshot=icon-192.png --window-size=192,192 file://…/icon-192.html
```

The SVG is also the browser-tab favicon (declared before the PNG, so browsers that support it prefer it). **An installed Android PWA caches its launcher icon at install time**: changing the mark does not reach a phone that already has it on the home screen — that needs a remove and re-add.

### App name

The app is called **Ça Compte ?**, written with a plain space before the "?", the same way **Ça Tétonne ?** is written. It appears in:

- `client/manifest.webmanifest`: `name` and `short_name`, which is the home-screen label.
- `client/index.html`: `<title>`.
- `client/js/views/header.js` `render()`: the `<h1>`.
- `client/js/views/login.js`: the name above the sign-in form.
- `client/js/i18n.js`, in English and French: `dashboard.welcomeTitle` and `bank.openInApp`. These two use `\u00a0` before the "?" so it cannot wrap onto a line by itself.
- `server/tools/dev-harness.mjs`: the mock bank's consent page.

The name a real bank shows on its consent screen comes from the application registered in the Enable Banking Control Panel. Nothing in this repo sets it.

When renaming, leave the manifest `id`, `start_url` and `scope` alone. An installed app is identified by those fields, so changing them leaves installs behind instead of renaming them. These also keep the old name on purpose: the repository, folders, Docker image and service, `budget.db`, the `bt-static-*` cache and the localStorage keys. A phone that already has the app installed may keep the old label until Chrome next checks the manifest. If it never changes, remove the app and add it again, as for the icon.

## Known gotchas

See the dated entries in `docs/WORKFLOW.md` under "Known technical constraints" (service worker cache masking a down server; container non-root uid and volume permissions; relative bind mounts in a Portainer git stack; WAL mode and `cp`-based backups; bank history windows and unattended-fetch caps; column migrations living outside `schema.sql`).

UX overhaul (2026-11) additions:

- **Render carry-over.** `render()` in `client/js/app.js` still rebuilds `#app` and `#modals` from strings, but carries user-edited field values and focus (by id, else `name` + `data-*`) across the rebuild unless the state rendered the field differently. A form that **stays open after a submit** must clear itself with `resetFields()` (`client/js/dom.js`), or it keeps the submitted text.
- **Dialog layers.** One keydown handler in `app.js` owns Escape and Tab for the topmost layer (picker over sheet over page, confirm over everything); `syncLayers()` in `dom.js` makes `#app` and lower dialogs `inert`. Every new panel needs `role="dialog"`, `aria-modal` and `aria-labelledby`, and must render in `#modals`.
- **Toasts.** `toast(message, { type, action, onExpire })` returns a dismiss function. `error` is the default type; confirmations pass `success`/`info`. Deferred deletes (Undo) send the request on expiry or on `pagehide`.
- **Money.** Format every amount with `money(value, { currency, signed, compact })` from `dom.js`; transaction figures use the active budget account's `currency` (`accountCurrency(state)` in `derive.js`). Display the stored `Uncategorized` through `t('common.uncategorized')`.
- **Server unreachable.** The service worker marks API responses it serves from cache (`X-BT-Cached-At`); the client shows the banner and pauses writes. HTTP error statuses (401/403) do not count as unreachable.
- **Data added by migrations** (`db.js` `migrate()`): global joint-split settings, `currency` on budget accounts, stored bank balances and opening balances for the real balance.

## Smoke test checklist

1. Press ＋ on Transactions: the add sheet's button stays disabled until amount and description are valid; add an expense and an income, then Undo one. Tap a row to open its details, edit it, delete it and Undo.
   - Create a category in Manage Categories and confirm it shows in a transaction's category picker; change one transaction's category, then run **Apply Rules to All** and confirm matching transactions follow.
2. Import a CSV; confirm rows parse, dedupe against existing transactions, and auto-categorize via rules.
3. Create/rename/delete a category rule; confirm it applies to matching transactions.
4. On the Dashboard, tap category chips (one, then several) and check the bars, trend and table follow; step back a month; toggle 6M/12M/All; tap a table cell and land on Transactions filtered to that category and month.
5. Add a savings account, record a deposit and a withdrawal; confirm balance and chart update. Add a recurring deposit rule and confirm catch-up applies correctly.
6. Switch **Appearance** (Match phone / Light / Dark) and the EN/FR language in the Settings menu; pick an accent from the colour swatches. Confirm all three persist across reload, and that the menu stays open while trying several colours.
7. Switch between accounts via the account switcher; confirm data is isolated per account.
   - At a phone width, confirm the wallet and the full app name are both visible, the switcher sits between them and the gear without touching either, and opening it drops a menu that stays inside the screen. Narrow the window to ~320px: the account name shortens, the app name does not.
8. Tap each of the four tabs in the bottom bar; confirm the active one takes the accent colour and that no card, selection bar or toast is hidden behind the bar at the end of a long list.
9. Open the **Filters** sheet on Transactions: pick a period and several categories; the summary next to the search field shows them, and the clear button resets. Search finds amounts too.
10. Install as a PWA on a phone over Tailscale; confirm offline reads still render (writes should fail gracefully when offline). A fresh install shows the wallet icon on the home screen — an existing one keeps the icon it was installed with until it is removed and re-added.
11. Link the fake bank in the dev harness with "import other currencies": the GBP account gets its own budget account and the link summary lists where each account went. The Dashboard shows the bank balance.
12. Set one row's category: the matching uncategorised rows in every account follow. Undo puts them back and takes back the learned rule; the row you edited keeps its category. Open the "To categorise" inbox from the Dashboard card or the line on Transactions, and categorise a group.
13. Stop the server and reload with the service worker registered: the "Can't reach your server" banner shows the data's age and edits are paused; Retry clears it once the server is back.
