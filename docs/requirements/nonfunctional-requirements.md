# Non-functional requirements

Engineering baseline for Mailroom. Product scope: [`../REQUIREMENTS.md`](../REQUIREMENTS.md).

## Implementation stack (reference)

| Area | Choice |
| --- | --- |
| Backend | Python 3.14+ (dev pin 3.15 via mise), FastAPI, SQLAlchemy 2 (sync) + psycopg 3, Alembic, uv; PyJWT and httpx for OIDC; dnspython and lxml for account autoconfiguration |
| Worker | procrastinate (psycopg 3) on the app's database, `python -m mailroom.worker`; it also watches folders over IMAP IDLE and syncs the mail index |
| Web | React 19 with React Compiler (Babel through `@rolldown/plugin-babel`; the message list opts out with `'use no memo'`, as TanStack Virtual's virtualizer changes in place, and so does `useBackCloses`, whose nested sheets' effects it mixed up), Vite, TanStack Router (code-based routes), TanStack Query (in-memory cache of the API's reads: the mail screen's, the Home summary, the accounts and the Filters lists), TanStack Virtual (the message list), Tailwind 4 + shadcn (`web/components.json`) with the app's own tokens (`web/src/index.css`), the Figtree font bundled from `@fontsource-variable/figtree`, Downshift (headless combobox: the command palette, the settings search), TipTap 3 (the composer's rich-text editor, loaded with it), i18next, Zod at the API boundary, ESLint `strictTypeChecked` (no Prettier) |
| Database | PostgreSQL 18 |
| Tests | pytest (+ xdist, one database per worker cloned from the migrated `mailroom_test`), Vitest (`node` and `jsdom` projects, each with an isolated twin for the files that mock modules) with axe-core for accessibility |
| Containers | Podman, `mailroom-api` and `mailroom-web` images; Quadlet for deploy |
| Component family | mailroom-core, the mail layer, as a uv workspace member in `backend/core` (its own tests run from there: `mise run test-core`), which reads hosts with `idna` (UTS #46, as browsers do); the filter engine inside it (`mailroom_core.filters`, imap-thingy until 2026-11-11); mailroom-mcp, retired, never was a dependency ([`../CONTEXT.md`](../CONTEXT.md)) |
| MCP server | the `mcp` SDK's low-level server, Streamable HTTP session manager and bearer-auth middleware, bounded to one minor because the app uses them directly ([`mcp.md`](mcp.md)) |

Tool pins: `mise.toml` (dev), the digest-pinned `.woodpecker/*.yaml` step images (CI), the
Containerfiles, `backend/.python-version`, `web/package.json` `packageManager`, and
`npm:chrome-devtools-mcp` in `mise.toml` for agent browser verification only. Renovate groups each
tool's pin sites (`renovate.json`).

## Security

**Threat model.** Each user is trusted with their own mail and nobody else's; **mail content is
not trusted at all**. A message is written by a stranger
and may try to run script, track the reader, phish, or — through the MCP — instruct a model.

### HTML mail

- HTML bodies render **only inside a sandboxed iframe**, whose `src` is a **standalone HTML
  document** the API serves (`GET /api/v1/mail/messages/{ref}/html`,
  [`mail-client.md`](mail-client.md)) with its own CSP header, not a `srcdoc`: a `srcdoc` iframe
  inherits the SPA's CSP, and an opaque-origin document gets no cookie for its `cid:` images. The
  HTML is sanitised by mailroom-core (`nh3`: allowlist, no script, forms, frames, `base` or event
  handlers; `cid:` parts inlined as `data:`) before it is served. The iframe's `sandbox` has
  `allow-scripts` but never `allow-same-origin`, so the message has an opaque origin and cannot
  reach the app's cookies, storage or API. The only scripts that run are the document's own two,
  each admitted by the CSP by its SHA-256 hash: the **height script** posts the document's height to
  the parent, which grows the frame to it, so the message scrolls with the page as one; the **image
  script** gives an image its inlined `data:` URI, sent after the text (base64 alone, so it cannot
  end the script element that holds it). The app
  takes a height only from that frame's window, and only a number. Never
  `dangerouslySetInnerHTML` mail content into the app's own document.
- The iframe document carries its **own strict CSP** (`default-src 'none'`; images only from
  `data:` (the inlined `cid:` parts), and once the user reveals remote content from `'self'`
  (Mailroom's origin, where the image proxy serves), a remote host only for a user who turned the
  proxy off; no script but those two, by hash (no inline handler or `javascript:` URL runs either),
  no forms, no frames, `base-uri 'none'`), in addition to server-side sanitisation of the HTML.
- **Dark mode is CSS in that document.** `?dark=1` changes only the served document's own
  `<style>` (dark colours, or an inverting `filter` with images inverted back, both off under the
  `#mailroom-original` fragment, which only the app's own empty element can be), under the same
  CSP (`style-src 'unsafe-inline'`) and sandbox: no script in the frame (its two scripts only
  measure it and place its images) or the app touches the message, and nothing of it reaches the app shell, which only picks the URL from its theme and
  the reader's toggle.
- **Wide HTML is fitted with CSS too.** The document wraps the message in a block of its own
  (a `class`, which `safe_html` keeps on no element of the message) that scrolls sideways
  whatever is wider than the frame. Given the message's layout width (`SafeHtml.layout_width`),
  stepped `@media (width<…)` rules zoom that block out so the layout fits a narrower frame, a
  phone's, as phone mail apps do (`html_document` in `api/routes/mail/read.py`): no script, and a
  browser without `zoom` scrolls instead.
- **HTML views kept:** each API process keeps the sanitised HTML views it made (its inlined
  `cid:` images included) in memory for 60 seconds, 32 MiB in all, the oldest dropped first
  (`mailroom.mail.service.read.HtmlViews`), so that opening a message reads and sanitises its HTML
  once: the read's remote check makes the view, and the frame's check and document, light or
  dark, take it. Keyed by the user and their accounts' revision, the message's account, folder,
  UIDVALIDITY and UID (whose content never changes), whether remote images are shown and whether
  through the proxy, or its copies alone: never answered to another user, nothing written to disk,
  gone with the process.
  With them, for ten minutes, each message's verified sender (DMARC passed for its one From) as its
  read found it, for `remote=sender` below; never whether the user trusts it, which is asked each
  time.
- The one HTML body shown outside that iframe is the **printable page** (`GET
  /api/v1/mail/messages/{ref}/print`), a tab of its own for the browser's print: the same
  sanitised HTML without remote images, boxed in so it paints nothing outside its own box and
  takes none of the page's own styles, its headers escaped, under a CSP that sandboxes it
  (popups only, for its links), loads nothing but `data:` images, runs no script and lets no one
  frame it. The source download (`…/source`) is a file, served as a part is.
- **No remote content by default.** Remote images are removed from the document and refused by its
  CSP until the user reveals them for that message (`?remote=1`); tracking pixels therefore never
  fire on open. A remembered sender's message asks `?remote=sender`: the server keeps remote
  images only if, as it serves that document, the user still remembers the message's verified
  sender, so a read the client kept (or another tab's) never shows remote content under a trust
  since removed. For a user who has everyone's images fetched on arrival, a message whose images
  Mailroom has all shows them unasked (`?remote=held`, checked again as it is served; never in
  Junk): their tokens answer from the copies alone, so no server learns of the opening. The only
  thing remembered is a **sender** the user chose
  (`app.remote_content_sender(user_id, address, created_at)`, one row per user and address), and
  only from a message whose DMARC passed at the account's own authentication server for its one
  From, which the server checks itself; it counts again only for such a message (`remote_trusted` in
  [`mail-client.md`](mail-client.md)), never for a From anyone could write. Logged as
  `remote_sender_added` / `remote_sender_removed` with `user_id`, never the address. What is removed
  whatever the user chooses: [`mail-client.md`](mail-client.md), the HTML route. Links open in a new
  top-level context with `noopener` and `noreferrer`.
- **HTML first, still in the frame.** A message with HTML opens on its HTML view, unless the user
  reads its sender as text (`app.sender_view_preference(user_id, address, view, created_at)`, one
  row per user and address, `view` only `text`). That choice only changes which view opens, so
  any From counts; it never loads remote content nor takes the HTML out of the sandboxed frame.
  Logged as `sender_view_text` / `sender_view_html` with `user_id`, never the address.
- **Links show where they go.** A link's `title` is always the host it goes to (IDNA as a browser
  computes it, UTS #46, so a lookalike in another script shows as `xn--…`), or none when no
  browser would take it for a host; the sender's is dropped. A link whose text names
  another host is marked, in the HTML and in the text body alike; `http(s)` URLs are read as a
  browser reads them (backslashes as slashes) before the host is taken. The check has no
  public-suffix list and reads text the sender may hide with styles: it warns, the title is
  what to trust.
- **HTML the user sends** is sanitised on the server by mailroom-core (`render.outgoing_html`,
  [`../core.md`](../core.md) — *Compose*): the same allowlists, no script, event handlers, forms,
  frames, objects or style sheets, links only `http(s)` and `mailto`, images only the message's own
  `cid:` parts (`data:` images become such parts), styles without `url()` or `expression()`; the one
  attribute it adds is `data-mailroom-signature` on a `div`, the signature's mark, dropped from a
  quoted or forwarded original. A signature is sanitised the same way, its raster `data:` images
  kept in it (100 KB together) until a message carries them as parts. The web composer's editor
  (TipTap) parses only `cid:` images (in *Settings*, for a signature, only `data:` ones), so a paste
  fetches nothing; it never renders mail HTML as HTML in the SPA's document, only the nodes of its
  own schema, a table's `style` cut to an allowlist without colours, positions or `url()`. A signature its schema cannot hold is shown in an `<iframe
  sandbox="allow-same-origin">` (no scripts; the same origin only lets the page read its height),
  and its HTML, the server's own sanitised one, goes back in the body as it is; a pasted block
  the schema cannot hold loses its mark, so no other HTML can come in that way.
- **Imported HTML** (designed mail, [`../core.md`](../core.md#designed-mail)) is mail content too,
  whoever built it: its HTML goes through the same `outgoing_html` (`data:` images left out, its
  `cid:` references kept for the checks), and only Content-Type and Content-Transfer-Encoding of
  the file's headers survive: From, Message-ID and the rest are Mailroom's, built as any send's,
  CRLF stripped. The `email` package parses it under caps (100 parts, 16 deep, the HTML and the
  text 3 MiB each, the other parts the attachment cap), and any exception it raises is
  `invalid_argument`, so nothing of the file reaches a log. The checks' Content-IDs and file
  names go to the user, and to an agent inside the untrusted envelope. It is previewed only
  through the message view's sanitiser and sandbox (`GET /messages/{ref}/html`, whose `dark` only
  changes the document's CSS, its CSP and the frame's sandbox the same), and sent only through
  the send gate, a test to the user's own address included.
- Plain-text rendering is the fallback and the default for the index.
- **No request on mail's behalf, but two.** Nothing a message names is fetched, with two
  exceptions. The first is a **one-click unsubscribe** (RFC 8058) the user asks for on one message (`POST
  /mail/messages/{ref}/unsubscribe`; never automatic, no MCP tool). The server reads the message
  itself and posts only when it has exactly one List-Unsubscribe, with an `https:` link, and one
  List-Unsubscribe-Post of `List-Unsubscribe=One-Click`, and a DKIM signature that signs both is
  the one the topmost Authentication-Results field of the account's own `authserv_id` passed
  (named by `header.d` and `header.b`); a header block cut at its cap is refused. The app sends
  it, never mailroom-core, through `safe_fetch` as a POST (*Outbound HTTP to a host from input*
  below): no cookies, no `Referer`, no redirect. Each attempt, refused ones included, is an
  audit record (`unsubscribe`), and the log line `mail_unsubscribed` carries `user_id`,
  `account_id` and the outcome, never the URL or the list (the message's read before it logs as
  `mail_unsubscribe_checked`). A `mailto:` unsubscribe is only a draft
  ([`mail-client.md`](mail-client.md), *Compose*) the user sends through the send gate.
- The second is the **image proxy** (`GET /mail/images/{token}`,
  [`mail-client.md`](mail-client.md)): a remote image of a message whose remote content the user
  shows, fetched by the app, never mailroom-core, through `safe_fetch` (`http://` on port 80
  allowed for it alone), so the image's server sees the instance, never the reader. A user can turn
  it off for themselves; their browser then asks the image's server itself. The proxy's refusal of private
  addresses and its lack of cookies (below) are then the browser's to provide, or not. Never an open proxy: it
  fetches only a URL sealed in a token the HTML view made for that user, serves only raster images,
  and logs no URL; the limits and the token are in [`mail-client.md`](mail-client.md). It also
  fetches the images of new mail before they are shown, for the senders the user always shows (DMARC
  passed) or for everyone, as they chose
  ([*Images fetched on arrival*](mail-client.md#images-on-arrival)). Those copies are the only
  images kept (`app.remote_image_copy`, revision `202612251315`): by user and the URL's SHA-256, in
  the clear, naming no message nor account, so they outlive both, up to 30 days; the URL itself is
  kept only while it waits to be fetched.

### The app

- **Separate users.** Every account, filter and suggestion belongs to one user, and every query
  that reads them is scoped to the signed-in user. Admins manage users and
  the instance's settings, not their mail. No sharing. See *Sign-in* below.
- **One service layer.** What a user may do with their accounts and filters (ownership by user id,
  the checks, the guards) lives in `mailroom.accounts.service`, `mailroom.filters.service` and
  `mailroom.mail.service`, which refuse with a `mailroom.errors.Refusal` (a kind, a `code`, a
  safe `message`). The REST routes only map them (`mailroom.api.refusals.http_refusal`:
  `not_found` 404 with the message alone, `invalid` 400, `conflict` 409, `busy` 429, `mail` by its
  code (`mail_status`: 502 by default), `unavailable` 503, `timeout` 504, `failed` 500), so every
  front end keeps the same rules.
- **Strict CSP on the app** (`web/nginx-default.conf`): `script-src 'self'` with no inline script
  (so the user's theme is set on `<html>` by the bundle itself, before its first render, from a
  copy kept in the browser) but the HTML mail view's height and image scripts, by hash, which the view of
  a kept message runs offline in a `srcdoc` frame under the app's policy ([`offline.md`](offline.md);
  `backend/tests/test_spa_csp.py`), fonts only from the app's own origin (bundled, under `default-src
  'self'`), `frame-ancestors 'none'`,
  `frame-src 'self'` (the HTML mail view), `object-src 'none'`, `base-uri 'none'`, plus `nosniff`
  and `Referrer-Policy: no-referrer`. The `/api/` location gets the last two but not the SPA's CSP:
  the API's HTML mail document sets its own. nginx hides the API's own copies of those two, so
  each is sent once. `style-src` allows `'unsafe-inline'` for UI-library style attributes
  (decided; revisit if that stops being needed). The production build fails on a chunk that
  evaluates strings (`eval`, `new Function`; `web/vite.config.ts`), which `script-src 'self'`
  would refuse at run time.
- **Installable, and opens offline.** `web/public/manifest.webmanifest` (standalone, at `/`, the dark
  background as `theme_color`, which Android takes for the installed app's navigation bar whatever
  the theme, since the page cannot change it; the light one as `background_color`) and its icons, drawn from the header's mark (an SVG, PNGs at 192 and
  512, a maskable 512, and a 180 `apple-touch-icon`), let a phone or a desktop browser install the
  app. nginx serves the manifest as `application/manifest+json`, which its stock types lack;
  `default-src 'self'` covers loading it, so the CSP names no `manifest-src`. The service worker
  keeps the build's files, so the installed app opens offline ([`offline.md`](offline.md); below). `web/src/manifest.node.test.ts`
  checks the manifest, its icons' sizes, the links in `index.html` and the nginx location. The
  PNGs are committed; `mise run web-icons` renders them again with `rsvg-convert`, the 192 and 512
  from `web/public/icon.svg` and the maskable 512 and `apple-touch-icon` from the full-bleed
  `web/icons/icon-maskable.svg` (kept outside `public/`, so it is not shipped), and the notifications'
  status-bar badge (`badge-96.png`, the mark alone in white on transparent) from `web/icons/badge.svg`.
- **The service worker** (`web/src/sw/sw.ts`, [`mail-client.md`](mail-client.md) —
  *Service worker*): pushed notifications, and the build's files kept for opening offline
  (`web/src/sw/shell.ts`, [`offline.md`](offline.md)). Its fetch handler answers the app's pages
  and kept files only, and, while *Offline mail* is on, the reads it keeps (below), searches,
  and the mail actions, queued while offline; every other request goes as it would without it. Built as a
  classic script (an IIFE, not a module worker, which not every browser registers) by a Vite
  plugin of its own (`web/vite.config.ts`): a second, small build bundling it with the locales'
  `push.json`, written as `dist/sw.js` under a name that never changes; the dev server bundles it
  afresh at `/sw.js` on each request. The build fails if it evaluates strings, as for the app's
  chunks. Typed under the WebWorker lib (`web/tsconfig.sw.json`, out of the app's project);
  its decisions are pure functions (`web/src/sw/notifications.ts`, `actions.ts`) with tests,
  its handlers tested under a fake `self`. A notification's *Archive* and *Mark read* are the
  organize routes the pages call, sent by the worker with the session's cookie: same-origin, so
  the cross-site check passes on `Sec-Fetch-Site` as for a page; no route or check of its own. nginx serves it
  at the root (`location = /sw.js`), so it controls the whole origin without
  `Service-Worker-Allowed`, with `Cache-Control: no-cache` and
  the server's headers repeated, as that location's own header drops them (checked by
  `web/src/sw/serving.node.test.ts`). It and `index.html`, which names the build's hashed
  assets, are served with `Cache-Control: no-cache` and neither an ETag nor an answer to
  `If-Modified-Since`: nginx makes both from the file's time and size, which the image build
  repeats across builds, so a revalidation would keep an old worker or page (same test). The CSP needs nothing more: the worker is a same-origin
  script, and fetches from the app's own origin only, as when its push service renews a subscription
  (`pushsubscriptionchange`: `GET /api/v1/me/push` for the key when the browser gives none, `POST
  …/devices` with the session cookie, a same-origin request the CSRF check takes). A pushed text
  reaches a notification only, as plain text; a page it opens is a path of the app's as the URL
  parser reads it (tabs and line breaks dropped), never another origin.
- **Mail kept on the device** (*Offline mail*, [`offline.md`](offline.md)): off unless the user
  turns it on for this device. Then the worker keeps the server's answers to a listed set of reads
  in Cache Storage, in the clear, as the browser keeps any site's data (`web/src/offline/policy.ts`
  `keptRead`: the user, accounts, folders, lists, views, quick views, tags and each message's
  read, document, attachments up to 1 MB and conversation; never a session, token, grant, send,
  audit or other setting), whatever their `no-store`, which is the point of keeping them. It is
  deleted on sign-out, on the server ending the session, as another user signs in, when turned
  off and after 30 days without the server seeing the device signed in. Nothing of it reaches
  another origin; the worker answers same-origin requests only, and none of these while it is off.
- **Staging installs as Mailroom staging.** `web/public/manifest-staging.webmanifest` is the same
  manifest named *Mailroom staging*, its icons the same mark with a band of the deploy banner's
  amber along the bottom (`*-staging*` beside each production file, rendered by the same
  `web-icons` task). One image serves every environment, so `index.html` names production's. A web
  container given `MAILROOM_DEPLOY_ENV` naming an environment the deploy banner shows (anything
  but production and development) serves staging's manifest, favicon and `apple-touch-icon` under
  production's URLs: `web/nginx/30-mailroom-head.sh`, run by the image's entrypoint, writes only
  the chosen suffix for nginx's `$mailroom_head` (tested by `web/src/deploy-head.node.test.ts`),
  so a browser that reads the links before the page runs (Firefox on Android) installs staging as
  such. Without it (dev, or a container not told), once `/api/v1/version` answers such an
  environment the banner points the head's manifest, favicon, `apple-touch-icon` and
  `apple-mobile-web-app-title` at staging's. Production, and a page whose `/version` has not
  answered, keep production's, so production never shows the staging icon. Chrome reads the
  manifest link when it installs and Safari reads the head when a page is added to the home screen
  or the Dock, both after the swap; the favicon changes in the tab once the API answers. The
  manifests carry no `id`: an app's identity is per origin, and staging's origin is not
  production's, so the two install side by side. nginx serves both manifests as
  `application/manifest+json`.
- The SPA and API are **same-origin** (Vite proxy in dev, nginx in the image), so `/api/` has no
  CORS configuration at all. Only the OAuth metadata, token, register and revoke endpoints answer
  CORS (any origin, no credentials), for browser-based MCP clients.
- **Secrets** (account passwords, tokens) are sealed at rest as mailroom-core seals them and never
  appear in logs, errors or API responses. See *Mail accounts* below. The Web Push key's private
  part is sealed the same way under a subkey of its own (*Web Push* below).
- **Mail metadata at rest.** The mail index (`app.mail_index_folder`, `app.mail_index_message`)
  keeps, per message of an indexed folder, what lists and search show without asking the server:
  From, To and Cc, subject, Date (with its UTC offset) and arrival time, flags and keywords, size,
  whether it has attachments, Message-ID, In-Reply-To, References root, thread key, List-Id, the
  snippet a list shows and on Gmail its labels and ids. Never a body or an attachment: a search for
  text stays live on the server. Rows are plain (no column encryption: the database's own protection
  applies), mail-derived and so untrusted, never written to a log line in clear, and read only
  scoped to their user (each message row carries its folder's user, enforced by its foreign key).
  They go with their account and their user, and a folder's with its switch turned off.
- **Conversations are not the sender's to join.** References and In-Reply-To are written by the
  sender, so a message joins a conversation on the index only when the user's index already
  holds the message it answers, in the same account, with the same subject without its prefixes
  (Gmail's own thread id stands); an action on a conversation never takes the user's own Sent
  and Drafts copies, and the web asks before trashing, archiving, moving or reporting whole one
  whose newest sender is new to it ([`mail-client.md`](mail-client.md#conversations)). Revision `202611211500`
  indexes the rows by Message-ID, References root and In-Reply-To, and sets the keys stored
  before by that rule.
- **Saved views** (`app.saved_view`, [`mail-client.md`](mail-client.md#views)): per user, a name
  and folder paths or a search line the user wrote (with whether it reads its folder's
  subfolders, `subfolders`, revision `202611261600`), kept plain and never logged; read only scoped
  to their user, they go with it, and an account's removal drops its folders from them.
- **Quick views** (`app.quick_view`, `app.quick_view_place`, revision `202612111000`,
  [`mail-client.md`](mail-client.md#quick-views)): per user, a name, the search line the user
  wrote, and folder paths and views, kept plain and never logged; read only scoped to their user,
  they go with it, a place with its view, folder or account. Revision `202612111100` made the
  default filters kept before (`app.default_filter`) into quick views, each the default of the
  folders and views that had it.
- **Tags** (`app.tag`, revision `202612161200`, [`tags.md`](tags.md)): per user, each tag's
  name, colour, order and the keyword and Gmail label it is kept as, kept plain and never logged
  but by id; read only scoped to their user, they go with it. The mail keeps a deleted tag's
  keyword or label.
- **Signatures** (`app.identity_signature`, [`mail-client.md`](mail-client.md#signatures)): per
  user, account and identity address, the name, HTML (sanitised) and text of each the user wrote,
  kept plain and never logged; they go with their account and their user.
- **Held sends** (`app.scheduled_send`, [`mail-client.md`](mail-client.md) — *Send state
  machine*): per user, the account, the draft's ref and send key, its subject and addresses (for
  the Scheduled list), its Message-ID and the key of the conversation it answers (for the
  message list's mark), an agent's connected app and grant, and when it goes, never logged
  but by id; read only scoped to their user, they go with their account and their user, their
  jobs with them.
- **Snoozes** (`app.snooze`, [`mail-client.md`](mail-client.md#snooze)): per user, the account,
  the message's `Message-ID` and size, the folder it came from, its Snoozed folder and ref there,
  its subject and sender (for the Snoozed list) and when it comes back, never logged but by id;
  read only scoped to their user, they go with their account and their user, their jobs with
  them (the messages stay in Snoozed).
- **Read receipts answered** (`app.receipt_answered`): the user, the account, the SHA-256 of the
  message's `Message-ID`, whether a receipt went and when, so that a message is not asked about
  twice and says what was answered; never the sender. They go with the account or the user.
- **Read receipts returned** (`app.receipt_returned`): the user, the account, the SHA-256 of the
  `Message-ID` the receipt names, whether or not that message is the user's, the address the receipt
  came from, whether it says the message was opened and when it arrived. They outlive the receipt's
  mail and go with the account or the user.
- **Vacation replies** (`app.vacation`, `app.vacation_replied`,
  [`mail-client.md`](mail-client.md#vacation-reply)): per user and account, the settings (days,
  subject, sanitised HTML, identity) and each sender answered with when, kept to answer a sender
  once in 4 days (the account's next claim deletes the older ones); never logged, read only scoped to their user, they go with their account and
  their user.
- **Deletes only deliberately.** Trash moves to `\Trash`, as in mailroom-mcp, and nothing is
  expunged but what a move copied elsewhere and **a draft Mailroom wrote**, by `UID EXPUNGE` of
  exactly that UID ([`mail-client.md`](mail-client.md), *The own-draft exception*); a draft
  written elsewhere goes to Trash. Mail is lost for good only by a filter's `delete` action, the
  user's own rule ([`filters.md`](filters.md)), a **folder's delete**
  ([`mail-client.md`](mail-client.md), *Folder management*) and a **move to another account**
  asked to delete the originals for good, only once their copies there are confirmed
  ([`mail-client.md`](mail-client.md), *Moving to another account*). Every permanent delete
  keeps these safeguards:
  - **a confirmation on the web** that says what goes for good (a folder's: its message count;
    a move's: how many originals, and from which account to which), and a guard on the server
    that the thing confirmed is still what goes (a folder's count read again: `folder_changed`;
    a move's originals removed only once each copy is confirmed);
  - **a destructive MCP tool** (`destructiveHint`), whose description says the loss is
    permanent and that it is called only on the user's explicit request;
  - **never a side effect**: it is its own call, never a step of another action (organizing,
    `mail_organize`, never deletes permanently);
  - **refusal tests**: each refusal is tested to leave the mailbox untouched;
  - **an audit record** for each call, refused ones included.
- **Sending** passes the send gate only: an `Admitted` token from `admit` is the one thing
  `deliver` takes, and the user's *Send* overrides a send mode except `off`. A send is counted and
  recorded before SMTP; a draft's send is keyed so it is delivered once (an agent's direct send has
  no key), and one whose delivery is uncertain is `unknown`, never retried by itself. A held send
  the worker sends goes through the same gate with the draft's key, so its job run twice delivers
  once; so does a vacation reply, keyed by the message it answers, its sender claimed before SMTP,
  and decided by the message's header fields only, never its text. Header values built from user
  input or mail have CR and LF stripped, and Bcc never goes in a transmitted header.
- **No read receipt by itself.** A message that asks for one ([`mail-client.md`](mail-client.md),
  *Read receipts*) has the user asked, and only their press sends it, or a call of its own from an
  agent or API token they approved for `mail_receipts`, a permission no other brings (with an external
  issuer, which approves no groups, every client has it while the instance serves the group): no
  setting or job does, nor does reading or triaging mail.
- **Learning never acts** ([`../REQUIREMENTS.md`](../REQUIREMENTS.md) — *Filter suggestions*).
- **Outbound HTTP to a host from input** (an email address's domain, a URL a document names, a
  client ID metadata document's URL, a one-click unsubscribe URL, a push endpoint, a remote image
  the image proxy fetches) goes through
  `mailroom.net.safe_fetch`, against SSRF: a GET, or a POST of a urlencoded form of at most 1 KiB
  or of a body as it is (with its content type and headers) of at most 8 KiB,
  to `https://` on the default port (or, for the image proxy alone, `http://` on port 80) with no
  credentials in the URL; every address the host resolves
  to must be public (a private, loopback, link-local, multicast, reserved or unspecified IPv4 or
  IPv6 address, an IPv4 one mapped or 6to4-embedded in IPv6 included, refuses the fetch), and the
  connection goes to that vetted address with the hostname kept for SNI, the certificate check and
  `Host`. No redirect unless the caller allows a few for a GET (a POST never follows one), each
  vetted again, and one to another host drops the caller's `Authorization` and `Cookie`; no
  environment proxy, no cookies, no `Referer`; connect and read timeouts, a deadline for the whole
  fetch and a cap on the body, which is asked for (`Accept-Encoding: identity`) and taken only
  unencoded, so no compressed answer grows past the cap. The caller judges the status and the
  content type. Tested on a mock transport and resolver.
- **Mail servers at internal addresses.** A user names their account's IMAP and SMTP servers, so
  every connection to one, the API's and the worker's, is made by `mailroom_core.net.connect`: it
  resolves the name once, connects only to addresses that are public (`is_public_address`, which
  `safe_fetch` uses too; one behind a NAT64 prefix counts as the IPv4 one it reaches) or that
  `MAILROOM_ALLOWED_INTERNAL_MAIL_HOSTS` lists, and checks the certificate against the name. Unlike
  `safe_fetch`, a name with both kinds is reached at those allowed. With none, nothing is connected
  to and the account fails with `internal_host`, whose message names the setting; the addresses go
  to the log alone. The user does learn that the name resolves to an internal address, which the
  message is for. The setting holds host names (exact, allowed whatever they resolve to), IP
  addresses and networks, comma or space separated; unset, none; another entry is left out with a
  warning.

### Editions

What they are: [`../REQUIREMENTS.md`](../REQUIREMENTS.md) — *Editions*. Code:
`mailroom.config.features`.

- **`MAILROOM_FEATURES`** is read once per process: by `create_application` in the API (after the
  root `.env`), and first thing by the worker (below). Comma separated, case-insensitive, trimmed;
  unset is every feature, blank is none. An unknown name is a `ValueError` naming the variable and
  the choices, so the API fails at import, as with an invalid `MAILROOM_MCP_AUTH`. The lifespan
  logs the effective features once.
- **What each one mounts:** `mail` the `/api/v1/mail` routes and their `NotStored` middleware;
  `filters` the filters router (rule sets, runs, the schema, an account's folders and
  `filter-settings`); `mcp` `/mcp` and its metadata, the built-in authorization server's routes and
  `/api/v1/oauth/requests` and `/api/v1/oauth/grants`. Without `mcp` the MCP variables are not
  read at all. `MailPool` is always built (an account's login test and the filters' folder
  picker use it); `SendRunner` exists only with `mail` or `mcp` (`AppContext.send_runner` is
  None otherwise). The base always mounts sign-in, SSO, users, accounts and
  linked identities.
- **The worker** reads it first, before the database: with neither `mail` (the index's sync) nor
  `filters` it logs why and exits 0, and an unknown name exits 1. Its rule set runs, scheduled
  dispatcher and the IDLE watch on INBOX for the rule sets need `filters`; the index's jobs and
  IDLE watches need `mail` (each job checks again when it runs).
- **The web app** takes the features from `/api/v1/auth/me` (all of them from an older API that
  does not name them) and keeps them across sign-in and sign-out. The nav, the Settings' connected
  apps, an account's *Run filters* switch and its send mode (shown with `mail` or `mcp`) follow
  them. A screen whose feature is off stays a route and says it is not available, without
  loading its chunk or calling its API. The one exception is the mail screen's chunk on a load
  that opens on it (`/mail`, or `/` for a user whose home is mail): it is fetched alongside
  `/me`, from what this browser kept of the last one (`mailroom.ui.opening`: the home and whether
  mail ran), and not where that said mail was off; `/me` still decides what is shown.
- **Cold screens are preloaded** once signed in (`web/src/auth/preload-screens.ts`, once per user
  and page load): two seconds after the screen opened, once its own reads are done, and one at a
  time as the tab is shown and the page idle (`requestIdleCallback`, a timer where it is missing),
  the chunks of the screens it offers that load when first opened (Mail, Filters, a rule set, a
  drafted filter, Activity, each settings category offered, *Admin* to an admin only), never a
  feature's that is off. Then their data, into the cache the screens read (shown at once on
  opening, read again behind it): the accounts, and with filters each account's
  rule sets, those for all accounts and the muted conversations, kept for the page's life rather
  than the cache's five minutes, marked stale when changed elsewhere (a rule set's page, a filter
  drafted, the spam offer, a mute), and shown with an error beside them when a read again fails.
  A sign-out empties the cache, so the next sign-in preloads again. Each of these is read from the
  app's tables alone; nothing the preload asks logs in to a mail server (no folder lists, quotas,
  keywords, signatures or vacation replies). Nothing at all on data saver (`saveData`) or a
  `2g`/`slow-2g` connection; a failure is dropped (`console.debug`), and the screen loads it again.
- **Account and user removal** still delete the filter rows of what they remove whatever the
  features: cleaning up is the base's job.
- **`/api/v1/auth/me` names the features to anyone,** signed in or not, so the web app knows them
  before anyone signs in: an unauthenticated caller learns which features an instance runs,
  nothing more.

### MCP server

Specification: [`mcp.md`](mcp.md). Code: `mailroom.mcp`.

- **`/mcp` takes a bearer token only** (an OAuth access token, or a personal API token in every
  mode: *Personal API tokens*), never the session cookie, so a browser's ambient
  credentials never reach it. The verifier maps a token to a user id (`AccessToken.subject`) and
  must have issued it for `{MAILROOM_PUBLIC_URL}/mcp`; every tool then goes through the service
  layer as that user. In external mode the token's `aud` stands for the resource: an
  external issuer's JWT is checked by `mailroom.auth.oidc` (asymmetric algorithms only) and maps
  to a user only through a linked sign-in.
- **DNS rebinding:** `Host` must be `MAILROOM_PUBLIC_URL`'s (421 otherwise) and an `Origin`, when
  sent, its origin (403).
- **Strict inputs:** each tool's arguments are a Pydantic model with `extra="forbid"` and
  `strict=True`, with the REST API's bounds; a refusal's message reaches the model, nothing else
  does ("Internal error", the details in the log).
- **Mail strings** a tool returns (a run's matched `from` and `subject`) are wrapped in
  `<untrusted_email nonce="…">…</untrusted_email nonce="…">`, the tag name inside neutralised
  (also after NFKC folding: when the folded text holds it, the folded text is passed on with every
  occurrence rewritten, even beside a plain one), as mailroom-mcp wraps mail.
- **Off the event loop:** tools are async and run database and IMAP work in worker threads, at
  most 10 at a time, so a slow mailbox stalls neither the API nor the REST routes' threads.
- **Per-user cap:** a user has at most 2 tool calls running at once in an API process; one more
  is refused at once with a busy tool error, so one user cannot hold every tool thread. Mailbox
  work has a wall-clock deadline: `dry_run` 30 s, `folders_list`, the `mail_read`,
  `mail_organize` and `mail_draft` tools 30 s, the `mail_send` tools 30 s for admission and then up
  to 45 s waiting for the delivery (a send not over by then is "not confirmed, do not resend"), `matching_act` 30 s for each of its
  batches, none started later than 10 s into the call (so about 40 s), and one such call of a user
  at a time in an API process (`tool_calls_busy`)
  (the mail pool's: the account's connections in use are cut, a `timeout` refusal; *Mail
  client* below).
- **Request size:** bounded after the bearer check and before any of the body is read
  (`RequestLimit` in `mailroom.mcp.app`): 40 MiB for a caller approved for `mail_draft` or
  `mail_send` who declares the length, at most 2 such requests per user in an API process (429
  beyond); 1 MiB for everything else (413). The web image's nginx allows `client_max_body_size 40m`
  on the exact location `/mcp`, with a 130 s read timeout, since a send is followed for up to 105 s.
- **Files from agents** ([`mcp.md`](mcp.md#files-from-agents)): decoded strictly, their type checked
  against their bytes, capped with the parts kept, and only as far as the send mode lets any
  message go.
- **Logs:** one `mcp_tool_called` per call, with `tool`, `user_id`, `client_id`, `grant_id`,
  `token_id`, `outcome` (`ok`, `refused`, `invalid_arguments`, `unknown_tool`, `failed`), `code`,
  `duration_ms` and `argument_keys`: the arguments' names, never their values. Changes log as from
  the web app, with `via` `mcp`.

### Built-in OAuth authorization server

Code: `mailroom.oauth`, self-contained (SQLAlchemy, the `mcp` SDK's authorize, token and register
handlers, httpx, and the `app.user` table; never the app's routes). Mounted when
`MAILROOM_MCP_AUTH` is `builtin` (the default) or `oidc` and `MAILROOM_PUBLIC_URL` is set. The `mcp` SDK is
bounded to one minor because the server relies on its handlers.

- **Issuer** `{MAILROOM_PUBLIC_URL}/oauth`, its RFC 8414 metadata at
  `/.well-known/oauth-authorization-server/oauth` (written by us: the SDK's advertises client
  secrets); endpoints `/oauth/{authorize,token,register,revoke}`.
- **Public clients only**, PKCE S256 only, one scope `mailroom`; `resource` must be
  `{MAILROOM_PUBLIC_URL}/mcp` (a token request naming another gets `invalid_target`). No client
  secret is ever issued, whatever a registration asks for.
- **Redirect URIs** on an allowlist: claude.ai's and claude.com's `/api/mcp/auth_callback`,
  ChatGPT's `/connector_platform_oauth_redirect` and `/connector/oauth/{id}`, `http://` loopback
  on any port and path, and `MAILROOM_OAUTH_EXTRA_REDIRECT_URIS` (https only).
- **Throttles** (in memory, per process): registration (`/oauth/register`) 10 per client key and
  30 per IPv6 /48 an hour; `/oauth/authorize` 30 per client key in 10 minutes; metadata document
  fetches 10 per client key in 10 minutes, whichever endpoint caused them. Over a limit is a 429
  with `Retry-After` (a fetch over its limit is not made). `/oauth/authorize` refuses a `state`
  over 1024 characters.
- **Registered clients** are capped at 1000; at the cap a registration evicts the oldest client
  that was never used and holds no grant, and is refused only when there is none. Clients without
  a grant are forgotten after a day if never used, after 30 days unused otherwise.
- **Client ID metadata documents:** a `client_id` that is an https URL on a host in
  `MAILROOM_OAUTH_CIMD_HOSTS` (default `claude.ai,claude.com,chatgpt.com`; empty turns them
  off), default port, with a path and no query, fragment or dot segment, is fetched with no
  redirects, 5 s in all and at most 64 KB. It must be a public client (its
  `token_endpoint_auth_methods_supported` listing `none` is enough), its `client_id` must equal
  the URL, and its redirect URIs must be on the allowlist. Cached in `app.oauth_client` for 24 hours. A refetch
  that fails in transit (timeout, transport error, a status other than 200) keeps the cached copy
  serving for up to 7 days after its last good fetch; a document that is fetched and invalid is
  not served. A failed fetch is remembered per process for 5 minutes and not repeated meanwhile.
  Against SSRF, the host allowlist is checked first, then the fetch goes through `safe_fetch`
  (*Outbound HTTP to a host from input* above), so an allowed host that resolves to a private
  address is never fetched: that, like a URL `safe_fetch` refuses or a document over the cap,
  counts as invalid; no answer in time, a host that does not resolve, a redirect or a transport
  error count as failing in transit.
- **Consent:** `/oauth/authorize` stores the request (10 minutes) and redirects to
  `/connect?request=<id>`. The first user to open it claims it; nobody else can see or decide it.
  In `oidc` mode it redirects to the SSO start instead, and the SSO callback claims the request
  for the session it signs the browser in with: no other session can see or decide it.
  Approving creates a grant (a connected app) for the tool groups the user checked, and a code;
  a choice that cannot be approved (none, a group not served, one without a group it requires)
  is a 400 that leaves the request open. The redirect carries `code`, `state` and
  `iss` (RFC 9207), and so does every error redirect back to the client, the SDK's included. The
  screen's API (`/api/v1/oauth/requests/{id}`) needs the session cookie, its `POST` is refused
  cross-site like any other, and an unknown, expired or another user's request is a 404; the SPA,
  not the API, navigates to the returned redirect URL.
- **Connected apps** (`/api/v1/oauth/grants`): a user lists, changes the tool groups and the limits of, and
  revokes only their own grants; revoking deletes the grant and its tokens, and grants left from
  an earlier mode stay revocable.
- **Tool groups per grant:** a grant records the groups its user approved, and its access token
  carries them, so `/mcp` lists and runs only those tools: a call to another served tool is
  refused (`not_approved`) and logged like any refusal. A token from an external issuer names
  no groups and gets every served one.
- **Limits per grant:** `account_ids` and `send_ceiling` (null: none) come with the access token
  and make the call's reach (`mailroom.reach`), carried on its `AppContext`: the services read the
  accounts through `AppContext.accounts`, cut to it with each send mode capped, and rows that name
  an account are cut by `Reach.covers`, so an account beyond is answered as one that is not the
  user's. Limits that cannot be read reach nothing and send nothing. The gate stays the one place
  sends are decided: it is given the capped account. The worker reads the grant again for a held
  send. Only the user's own accounts can be chosen (400 `accounts_not_approvable`, the request
  left open); one removed is taken out of the grants, never leaving one unlimited.
- **Opaque secrets, hashed:** request ids, codes and tokens are 256-bit random strings and only
  their SHA-256 is stored. A code is single use and marked used as it is read, so a failed PKCE
  check burns it; 10 minutes. A used code stays until it expires, and presented again it ends its
  grant and the tokens issued from it (RFC 6749, 4.1.2). Access tokens last 1 hour, refresh
  tokens 30 days and rotate on every use; a spent refresh token presented again ends the whole
  grant. Revoking either token ends the grant. Removing a user removes their grants (cascade).
  Expired rows are swept on writes.
- **Logs:** `oauth_client_registered`, `oauth_client_registration_refused` (with `reason`),
  `oauth_client_registration_throttled`, `oauth_client_evicted`, `oauth_authorization_throttled`,
  `oauth_client_document_refused`, `oauth_authorization_approved`, `oauth_authorization_denied`,
  `oauth_token_issued` (`trigger`: `authorization_code` or `refresh_token`),
  `oauth_authorization_code_reused`, `oauth_refresh_token_reused`, `oauth_grant_revoked`,
  `oauth_grant_groups_changed` (with the groups `added` and `removed`),
  `oauth_grant_limits_changed` (with `account_ids` and `send_ceiling`),
  `oauth_sso_signed_in` (`oidc` mode: the SSO callback claimed a request), with
  `user_id`, `client_id` and `grant_id` where known; never a token.
- **`/mcp`'s verifier** in builtin mode: an access token is looked up by its hash, so a revoked or
  expired one stops working at once; the `AccessToken` names the user and carries `grant_id` and
  the grant's `tool_groups`, `account_ids` and `send_ceiling`.

### Sign-in

- **Users** (`app.user`): a username, stored lowercase (1-64 of `a-z 0-9 . _ -`, starting with a
  letter or digit), an Argon2id password hash (passwords of 12-1024 characters), an admin flag,
  an optional home time zone (`time_zone`, an IANA name; null means UTC), and what "mark all as read"
  on a folder with subfolders does first (`mark_read_subfolders`, true by default: them too;
  revision `202611191200`), and how far back the mail index keeps their mail
  (`index_max_age_days`, null for no limit of their own; revision `202611201300`), and whether
  the web groups their lists by conversation (`conversations`, true by default; revision
  `202611211400`), whether *All inboxes* takes in INBOX's subfolders (`inbox_subfolders`, false by
  default; revision `202611241400`), whether the remote images they show load through the image
  proxy (`image_proxy`, true by default; revision `202612251200`), whose are fetched as mail arrives
  (`images_on_arrival`, `trusted` by default; revision `202612251315`), which built-in views the web's
  sidebar shows (`shown_views`, *All inboxes* alone by default; revision `202611271000`), how the
  web looks (`appearance`, below; revision `202611222000`), and when a browser of theirs last
  reached the API (`last_seen_at`, to within five minutes, kept past the end of their sessions;
  revision `202612111200`). `mise run create-user` makes one; startup warns while there are none. An
  unknown username still checks a dummy hash, and both failures answer the same 401, so neither
  timing nor wording tells whether a user exists.
- **Sessions** (`app.user_session`): one per signed-in browser, deleted with their user. The
  cookie `mailroom_session` carries a random token; the database keeps only its SHA-256. An absolute
  lifetime of `MAILROOM_SESSION_TTL_DAYS` (default 14), no sliding renewal; signing out deletes the
  row, and a login sweeps expired ones. Every route but health, readiness, version, login, logout
  (idempotent, so an expired tab can still sign out), `auth/me` (which answers `{"user": …, "features": […]}`),
  SSO's `auth/oidc/*`, the mail accounts' sign-in callback (`accounts/oauth/callback`) and the image
  proxy (`mail/images/{token}`, authorised by its token) depends on `require_caller` (`backend/mailroom/api/deps.py`) and answers 401 without a valid
  session, or a personal API token where the route is open to them (below).
- **Sessions list** (`GET /api/v1/auth/sessions`, `DELETE …/{id}`, `POST …/end-others`; the cookie
  only, the user's own only; revision `202611241100`): each live session's `device`, `ip`,
  `created_at`, `last_seen_at`, `expires_at` and whether it is `current`, that one first. `device`
  names the browser and the system (`Firefox · Linux`) from fixed tables
  (`mailroom.auth.sign_in_client`), null when neither is recognised; the User-Agent itself is never
  kept. `ip` is recorded at sign-in as far as `session_ip` goes (*Instance settings*): nothing, an
  IPv4 /24 or IPv6 /48 (`203.0.113.x`, `2001:db8:1:x`), or all of it. The list shows no more than the
  setting allows now, but what an earlier setting recorded stays stored until its session ends.
  `last_seen_at` is written at most every 5 minutes, by any request the session
  signs in and by its open live updates. Ending one is a 404 for an id that is not the user's, and
  a 409 `current_session` for this one, which ends by signing out. An ended session's next request
  is a 401, and its live updates end at their next heartbeat. The web lists them in *Settings*.
- **Cookie:** `HttpOnly`, `SameSite=Strict`, `Path=/`, and `Secure` except with
  `MAILROOM_ENV=development` (the dev server is plain HTTP).
- **CSRF:** no token. Same origin plus `SameSite=Strict`, and `CrossSiteRequestMiddleware` refuses
  (403) a state-changing `/api/` request whose `Sec-Fetch-Site` is not `same-origin`, or, without
  that header, whose `Origin` names another host. Add a token only if the API ever serves another
  origin.
  A personal API token changes nothing here: the check comes before, whoever the request speaks for.
- **Login throttling:** after n consecutive failures a client waits 2^(n-1) s, capped at 15 min,
  before an attempt is even checked (429 with `Retry-After`); an attempt counts from the moment it
  is let through, so parallel guesses wait too, and a success resets it. A client is an IPv4
  address or an IPv6 /56: the last address the host's reverse proxy appended to `X-Forwarded-For`,
  which the web container's nginx passes on and uvicorn trusts from loopback. In memory, per API
  process.
- **Managing users** (`/api/v1/users`, admins only: 401 signed out, 403 otherwise): add,
  remove, reset a password, sign out, make an admin or no longer one (`PUT users/{id}/admin`). Nobody
  removes themselves or changes whether they are an admin, and both lock the two users' rows in id
  order first and refuse whoever is no admin any more, so two admins acting on each other at once
  leave one: there is always an admin. The list says when each was last seen, how they can sign in
  now (`sign_in`: `password` while passwords work, `external` once linked to the provider) and how
  many mail accounts they have. A reset ends all of that user's sessions, and is not for the admin's own password; removing a
  user deletes their sessions with them. A reset lets an admin sign in as that user, so it is
  logged; a reset that the user must complete themselves is a later option, not a promise. With
  `revoke_access` (false when absent; the web's form has it ticked) it also revokes all their API
  tokens and their grants, in the same transaction (`mailroom.auth.app_access`), logged as each
  is alone (an external issuer's tokens are not Mailroom's to revoke). *Sign out*
  (`POST users/{id}/sign-out`) ends all of a user's sessions, with `revoke_access` as in a reset,
  and leaves the password; it works while passwords are off, and is not for the admin's own
  sessions (400 `cannot_sign_out_self`). They can sign in again.
- **Instance settings** (`GET`/`PUT /api/v1/admin/settings`, admins only, as above;
  `app.instance_setting`, revision `202611241000`): `audit_retention_days` (a JSON integer, 1-3650;
  until set, `MAILROOM_AUDIT_RETENTION_DAYS`, 90 without it), `session_ip` (`none`, `partial`,
  the default, or `full`: what of the client's IP a session records at sign-in, and at most shows) and
  `external_sign_in_only` (a JSON boolean, false until set; *External sign-in only* below) and
  `sign_up` (false until set; turning it on without a provider is a 409 `sign_up_not_configured`). A `PUT`
  carries only the settings to change, so that a form left open undoes no other admin's change;
  anything else (null included) is a 422. Only the settings it changes get a row, with who changed it
  and when (null once that admin is removed), so the others keep following their defaults; a stored
  value that is no longer an option reads as its default; `GET /api/v1/admin/settings/defaults`
  answers the defaults (the environment's retention included), which the web shows beside each
  setting. Read through a 5-second cache in each
  process, which a change there drops (`mailroom.config.instance_settings`). The web's form is
  *Admin › Instance settings*.
- **Instance health** (`GET /api/v1/admin/health`, admins only, as above): the worker, its
  queue, held sends and snoozes, failing accounts and the database, with what needs attention
  ([`operations.md`](operations.md) — *Health*). It reads procrastinate's tables, every user's
  account names and the server's `pg_stat_database`; it never answers an address, a folder's name,
  a subject or a sender.
- **External sign-in only** (`mailroom.auth.password_sign_in`): while `external_sign_in_only` is
  on, `POST auth/login`, `POST auth/password` and an admin's `POST users/{id}/password` answer 403
  `password_sign_in_off` (logged as `password_refused`; signing in is refused before the throttle and
  before the password is looked at, the other two once the session, and admin, is checked), and the
  web shows only the provider's button on the sign-in screen and hides both password forms. A user
  without a linked sign-in then cannot sign in, unless `MAILROOM_OIDC_LINK_CLAIM` links them. Sessions
  stay, and so do API tokens and connected apps; users are still added (the password they get waits),
  and `mise run create-user` works. Read from the database on each request.
  - **Turning it on** is a 409 `external_sign_in_not_configured` without an SSO provider, and
    `external_sign_in_not_linked` for an admin with no sign-in linked from it (logged as
    `external_sign_in_only_refused`); turning it off never is. A change is logged as
    `external_sign_in_only_changed` with `outcome` `on` or `off`. The settings' answer adds
    `external_sign_in` (`available`, `not_configured` or `not_linked`, for the admin who asks) and
    `password_sign_in_forced`.
  - **Against lockout:** `MAILROOM_PASSWORD_SIGN_IN=on` overrides the setting (startup warns that it
    is set, and that any other value is ignored), and without a provider the setting has no effect.
    While passwords are off, or for a user without one, unlinking the last sign-in of the provider is
    a 409 `only_sign_in`.
  - **Cutting a user off:** disabling them at the provider only stops new sign-ins through it. Their
    sessions live to their end (`MAILROOM_SESSION_TTL_DAYS`), their API tokens until they expire (some
    never do) and their connected apps for as long as they keep refreshing. The user ends theirs in
    *Settings*, and an admin ends all of them with *Sign out* and `revoke_access` in *Admin ›
    Users*: disable the user at the provider first.
- **Own password** (`POST /api/v1/auth/password`): needs the current one, checked through the
  login throttle (the same per-client counter as sign-in) so a borrowed session cannot guess it;
  keeps this session and ends the others. `revoke_access` as in a reset, unticked in the web.
- **Time zones.** The **home zone** (`PUT /api/v1/auth/me/time-zone`, `{"time_zone":
  "Europe/Rome"}`): any letter case, kept as the IANA name; an unknown zone is a 422, `null` unsets
  it (UTC). `auth/me`'s `user` carries it (`time_zone`). It is the zone of what runs without the
  user: vacation replies' days, the filters' `older_than_days` (a dry run's too) and the index's
  age limit. The web saves the browser's once when it finds a signed-in user without one. Each
  session also keeps the zone **its device** is in (`app.user_session.time_zone`, revision
  `202612251100`; `PUT /api/v1/auth/me/device-time-zone`, same body, not null; answers
  `{"changed": …}`, on which the web reads again what it shows): a search's days, a reply's and a forward's dates, the
  print page, the send limit's refusal and the audit export's days are that zone's. A caller whose
  zone is not known (an API token, an agent whose call [gives
  none](mcp.md#time-zone)) gets that of the live session that told its zone last
  (`time_zone_at`), else the home zone (`AppContext.time_zone`). The web tells it when it opens and
  when the user comes back to it (at most every 5 minutes, or at once when the zone changed), so a
  tab left open on another computer does not count, though its live updates keep the session seen.
- **Own "mark all as read" default** (`PUT /api/v1/auth/me/mark-read-subfolders`,
  `{"mark_read_subfolders": false}`, a JSON boolean): whether marking a folder with subfolders
  read takes them too unless the user picks the other item
  ([`mail-client.md`](mail-client.md) — *Folder management*). `auth/me`'s `user` carries it;
  logged as `mark_read_subfolders_changed`. The web sets it in *Settings*.
- **Own index age limit** (`PUT /api/v1/auth/me/index-max-age`, `{"index_max_age_days": 365}`,
  a JSON integer from 1 to 36500, or null): messages older are not indexed, and stay readable
  live; `MAILROOM_INDEX_MAX_AGE_DAYS` caps it for everyone
  ([`mail-client.md`](mail-client.md) — *Index*). `auth/me`'s `user` carries it; logged as
  `index_max_age_changed`.
- **Own All inboxes choice** (`PUT /api/v1/auth/me/inbox-subfolders`, `{"inbox_subfolders":
  true}`, a JSON boolean): whether *All inboxes* takes in INBOX's subfolders
  ([`mail-client.md`](mail-client.md) — *Views*). `auth/me`'s `user` carries it; logged as
  `inbox_subfolders_changed`. The web sets it above the *All inboxes* list.
- **Own image proxy choice** (`PUT /api/v1/auth/me/image-proxy`, `{"image_proxy": false}`, a JSON
  boolean): whether the remote images the user shows load through the image proxy
  ([`mail-client.md`](mail-client.md#get-imagestoken)) or straight from their servers. `auth/me`'s
  `user` carries it; logged as `image_proxy_changed`. The web sets it in *Settings*.
- **Own images on arrival choice** (`PUT /api/v1/auth/me/images-on-arrival`,
  `{"images_on_arrival": "trusted"}`, or `off` or `everyone`): whose remote images are fetched as
  mail arrives ([`mail-client.md`](mail-client.md#images-on-arrival)). `auth/me`'s `user` carries
  it; logged as `images_on_arrival_changed`. The web sets it in *Settings*.
- **Own sidebar views** (`PUT /api/v1/auth/me/shown-views`, `{"shown_views": ["all_inboxes",
  "all_sent"]}`, each of `all_inboxes`, `all_sent`, `all_drafts`, `all_archive`, `all_junk`,
  `all_trash`): which built-in views the web's sidebar shows, kept in that order
  ([`mail-client.md`](mail-client.md) — *Views*). `auth/me`'s `user` carries it; logged as
  `shown_views_changed`. The web sets it from *Show in sidebar* beside *Views*.
- **Own conversations default** (`PUT /api/v1/auth/me/conversations`, `{"conversations":
  false}`, a JSON boolean): whether the web's lists are grouped by conversation
  ([`mail-client.md`](mail-client.md#conversations)). `auth/me`'s `user` carries it; logged as
  `conversations_changed`.
- **Own appearance** (`PUT /api/v1/auth/me/appearance`, some of `{"theme", "accent",
  "density", "text_size", "reading_pane", "home", "swipe_left", "swipe_right", "row_actions",
  "touch_row_actions", "quick_actions", "single_key_shortcuts"}`, at least one;
  null leaves one as it is): how the web looks, the same on every device
  (`mailroom.auth.appearance`); `home` is the page the app opening on `/` shows (`all_inboxes`, `mail`, `filters`,
  `accounts` or `activity`; another where the instance does not offer it); `row_actions` is a list of at most three distinct actions, empty for none, and
  `touch_row_actions` one of at most two; `quick_actions` orders the actions on an open message,
  on selected messages and on a row, each once, one left out going where the default order has it; `single_key_shortcuts`, a JSON boolean, says
  whether the web's shortcuts of one character alone work. `app.user.appearance` (JSONB) keeps only the choices the user
  made, merged over the earlier ones, so a later change of a default reaches whoever never chose;
  `auth/me`'s `user` carries every choice, a default where none was made or where a stored one is
  no longer an option. An unknown choice or option is a 422; logged as `appearance_changed`. The
  web reads an option it does not know as its default too (`web/src/api/auth.ts`), so neither an
  older nor a newer API breaks sign-in. What suits one device only (a pane's width or height, a
  collapsed folder pane, the account Mail last showed) stays in that browser, under
  `mailroom.ui.<name>` (`web/src/lib/device-prefs.ts`).
  The theme, accent and text size are also copied there (`mailroom.ui.look`, `web/src/theme/look.ts`)
  so a load starts in them before `auth/me` answers; the server's value then replaces the copy.
  The home is copied the same way, with whether mail ran (`mailroom.ui.opening`,
  `web/src/auth/opening.ts`), only to fetch the mail screen's code early (*Editions*).
  Every accent, light and dark, meets WCAG AA for its text pairs (*Accessibility*), which
  `web/src/theme/contrast.node.test.ts` checks against `index.css`. Native checkboxes, radios and
  ranges take the accent too (`accent-color` from `--primary`).
- **A session ending under the user:** any 401 from the API but a refused sign-in signs the web
  app out (`onSessionEnded` in `web/src/api/http.ts`), and the sign-in screen says the session
  has ended.
- **Refusals** about users answer 400 with `{"detail": {"code", "message"}}`; the web app words
  each `code` itself, in the reader's language.
- **Logs:** `login_succeeded` (with `user_id`; `via="sso"` through SSO), `login_failed`,
  `logout`, `session_ended` and `other_sessions_ended` (with `user_id`, the latter with the
  `count`), `user_created`, `user_removed`, `password_reset`, `user_signed_out` and
  `user_admin_changed` (with `user_id`, the admin, and `target_user_id`; the last with `outcome`
  `on` or `off`),
  `instance_settings_changed` (with `user_id`, the admin, and the `settings`' names),
  `sign_up_changed` (with `outcome` `on` or `off`), `user_signed_up` (with the new `user_id`),
  `sign_up_refused` (with `outcome`, its code), `sign_in_unblocked`,
  `password_changed`, `mark_read_subfolders_changed`, `index_max_age_changed`,
  `conversations_changed`, `inbox_subfolders_changed`, `image_proxy_changed`,
  `images_on_arrival_changed`, `shown_views_changed`,
  `appearance_changed`, `password_change_failed`, `sso_refused` and `sso_failed` (with the
  `outcome`), `sso_not_linked`, `sso_identity_linked` (with `user_id` and `via`: `profile` or the
  link claim), `sso_identity_unlinked`; never a password, a token, or a username.

### Personal API tokens

Code: `mailroom.auth.api_tokens`, `mailroom.api.deps`, `mailroom.api.token_access`,
`mailroom.mcp.verifier`.

- **Token** (`app.api_token`, revision `202611241300`; deleted with its user): `mrt_<prefix>_<secret>`,
  8 hex digits and 256 random bits. The row keeps the prefix, to show, and the whole only as its
  SHA-256, with its name, `tool_groups`, `account_ids` and `send_ceiling` (as a grant's:
  [`mcp.md`](mcp.md) — *Limits*), `last_used_at` (written at most once a minute) and `expires_at`
  (null for never). Revoking deletes the row, so the next request is a 401; an expired one is a
  401 too and stays listed until revoked. A removed account leaves the tokens narrowed to it, and
  one left without any reaches none. Never logged.
- **Managing** (`GET`/`POST /api/v1/me/api-tokens`, `DELETE …/{id}`; the cookie only, the user's
  own only): a `POST` takes `name`, `groups` (checked as at consent, 400 `groups_not_approvable`),
  `account_ids` and `send_ceiling` (400 `accounts_not_approvable`), and `expires_in_days` (30, 90,
  365 or null), and answers the `token` that once. 50 per user (409 `too_many_tokens`). The groups
  offered are those the MCP server serves or, with it off, those `MAILROOM_MCP_TOOL_GROUPS`
  selects that the instance has REST routes for; one no longer offered is not held.
- **On the REST API:** `Authorization: Bearer`, without the session cookie. Both at once is a 400
  `two_credentials` rather than one quietly winning (other schemes' credentials are not read). A
  route refuses every token (403 `token_not_accepted`) unless marked `open_to_tokens` with the
  tool groups that open it, one of which the token must hold (403 `token_not_approved`): those
  with an MCP counterpart, and reads and organize writes of the same kind (the exports too),
  cancelling and moving a held send among them (audited as `send_cancel` and `send_reschedule`,
  refused ones too once the worker has taken it). Closed, so the
  cookie's only: password, profile settings, sessions, push devices, linked sign-ins, users,
  instance settings, grants and consent, tokens; an account's settings, test, quota, deleting a signature and
  vacation reply, and
  the user's limits (a token could widen itself through them); the test send, one-click
  unsubscribe, live updates, and what only serves the web's screens. A test lists the open routes,
  so a new one is a decision.
- **It acts as an agent, not as the user:** its reach narrows `AppContext` as a grant's does; the
  send gate takes its sends as an agent's (the account's send mode and the ceiling apply, and
  `confirm_resend` is ignored), whatever the route says; `/accounts` gives what `accounts_list`
  does; filters change only on a disabled rule set, and enabling one takes `filters_run`. Its held send
  keeps the token and fails once that is revoked or expired (`token_revoked`) or no longer allows it
  (`not_approved`). Its records say `agent` with the `token_id`, named after it while it exists.
  One `api_token_request` line per request: `user_id`, `token_id`, `outcome`.
- **On `/mcp`**, in every mode: `PersonalTokenVerifier` takes a token of that form first and leaves
  any other to the mode's own verifier; its `AccessToken` carries the claims a grant's does.

### Single sign-on

- **Off** unless `MAILROOM_PUBLIC_URL` and `MAILROOM_OIDC_ISSUER`, `_CLIENT_ID` and
  `_CLIENT_SECRET` are all set (a warning names what is missing). `MAILROOM_PUBLIC_URL`
  (`backend/mailroom/config/public_url.py`) is an origin, `https://` or plain `http://` on loopback,
  with a valid host (an IP address or an ASCII DNS name: letters, digits, inner hyphens) and the
  scheme's default port dropped (`:443`, `:80`), parsed once at startup (anything else is ignored
  with a warning, as if unset); the callback, `{MAILROOM_PUBLIC_URL}/api/v1/auth/oidc/callback`, is
  never built from a request's `Host`.
- **Provider** (`backend/mailroom/auth/oidc.py`): discovery (`issuer` must match, a trailing slash
  aside; every endpoint `https://` or loopback) cached for an hour, the JWKS fetched over `httpx`
  with no redirects, a 5 s timeout and a 256 KB cap, refetched when a token names an unknown `kid`
  (at most every 30 s). A failed fetch of either is cached too: not tried again for 30 s, and
  meanwhile the last good copy (up to a day old) stays in use, with a warning, so a provider
  outage neither piles requests up behind the fetch nor signs everyone out. A token's header (`alg`,
  `kid`) is checked before anything is fetched. JWTs (`verify_jwt`, also the MCP server's for an external issuer) are
  checked with PyJWT: RS256, ES256, PS256 or EdDSA only, **never HS\*** or `none`; `iss`, `aud`,
  `sub`, `exp` and `iat` required, 60 s of leeway. An ID token also needs the flow's `nonce`, and
  `azp` equal to the client when it has several audiences or names one.
- **Flow** (`backend/mailroom/auth/sso.py`): authorization code with PKCE (S256) and a nonce,
  client secret by HTTP Basic (or in the form when the provider supports only that). `start`
  stores the flow in `app.sso_login_state` under the SHA-256 of `state` (10 minutes, swept on
  each start, at most 10 000 at once and 20 per client; a client, by `client_key` as for the
  login throttle, starts at most 10 a minute, in memory per process: else `busy`) and sets `mailroom_sso_binding`, a random token whose
  SHA-256 the row keeps: `HttpOnly`, `SameSite=Lax` (it must come back on the provider's
  cross-site redirect), `Path=/api/v1/auth/oidc`. The callback deletes the row before anything
  else (single use) and refuses it without the matching cookie, so a callback another browser
  started is never signed in (login CSRF). `return_to` is a path on this site (`/…`, never
  `//host`, `/\host`, a scheme or a control character), else `/`. A sign-in answers with a page
  that goes on to `return_to` by a meta refresh (`no-store`, `Referrer-Policy: no-referrer`,
  `default-src 'none'`, no script) rather than a redirect, so the `SameSite=Strict` session cookie
  goes along from this site; a link and the failures redirect.
- **Who signs in:** the user an `app.external_identity` `(issuer, sub)` links to, deleted with
  their user. Linking from the *Settings* (`intent=link`) needs the session, which the
  `SameSite=Strict` cookie only brings from this site, and refuses a sign-in already linked to
  someone else. With `MAILROOM_OIDC_LINK_CLAIM=preferred_username` (the only value; anything
  else, `email` included since a username never holds an `@`, is ignored with a warning) an
  unlinked sign-in whose `preferred_username` equals an existing username exactly (no case
  folding or trimming) links on first use, unless that user already has a sign-in linked from
  the issuer; an existing link never moves. The provider must not let users choose or change
  their usernames, or one could claim another's account. Nobody is created but by sign-up
  ([`operations.md`](operations.md) — *Sign-up through the identity provider*): with the
  instance's `sign_up`, a `login` flow (never `link` nor `mcp`) whose `(issuer, sub)` finds nobody,
  even through the claim, creates a user named by `preferred_username` lowercased, never an
  admin, without a password (`password_hash` null, revision `202612111300`), with the sign-in
  linked, in one transaction; a username taken or not allowed is `sign_up_taken` or
  `sign_up_invalid`, and a sign-in in `app.blocked_sign_in` is `sign_up_blocked`. Removing a user
  puts their linked sign-ins there, in the removal's transaction; `GET users/blocked-sign-ins`
  lists them, `DELETE users/blocked-sign-ins/{id}` lets one in again.
- **Failures** come back to `return_to` with `sso_error=<code>` (`not_linked`, `state_invalid`,
  `browser_mismatch`, `denied`, `unavailable`, `failed`, `identity_taken`, `signed_out`,
  `not_configured`, `busy`, `sign_up_taken`, `sign_up_invalid`, `sign_up_blocked`), which the web
  app words.
- **Routes:** `GET /api/v1/auth/oidc/config` (`{enabled, name, password_sign_in}`, the
  last whether passwords work: *Sign-in*, *External sign-in only*), `/start`, `/callback`;
  `GET /api/v1/me/identities` and `DELETE /api/v1/me/identities/{id}` behind the session.

### Mail accounts

- **Storage:** mailroom-core's `AccountStore(engine, str(user.id))` over its schema `core` in the
  app's database: one settings document per user (revisions, replaced whole) and the passwords
  sealed beside it (AES-256-GCM under a subkey of `MAILROOM_SECRETS_KEY`, 64 hex digits, bound to
  the account: its former slug, else its id; [`../core.md`](../core.md) — *Compatibility*). Without the key (or with a malformed one)
  startup warns, the accounts stay listed, and adding, a new password, a test or a folder listing
  answers 503 `secrets_key_missing`. The app's own `app.account_filter_settings(user_id,
  account_id, run_filters)` holds the Run filters switch; no row is off.
  `app.account_handled(user_id, account_id, mark)` holds what it keeps
  [Handled](filters.md#handled) as; no row is the star. A change is logged as
  `account_handled_changed`, with the mark's kind only.
- **Ids:** an account's id is a positive integer from mailroom-core's `account_ids` sequence,
  given when the account is added, unique across the instance and never reused; the web never
  shows it. Accounts added before were numbered by `core_0004` and the app's `202611171200`,
  which rewrote every stored id in one upgrade (the settings and their history, sealed secrets,
  send log and draft send keys, rule sets, Run filters switches, audit records and their
  `destination_account` / `source_account`, run reports, waiting jobs' locks), naming an unnamed
  account by its slug unless another of the user's accounts already has that name (compared
  trimmed and case-insensitively; slugs, all lowercase, never clash with each other). Refs and
  cursors made before read as `stale_reference`.
- **API** (`/api/v1/accounts`, the signed-in user's own; another user's id is a 404, one that is
  not a positive integer a 422): list, add (`POST`, with the password and no id: the answer
  carries it), edit (`PUT /{id}`; no password keeps it), remove
  (`DELETE /{id}`, its switch too), `POST /{id}/test` (an IMAP login and logout:
  `{"ok", "code", "message"}`), `GET /{id}/quota` (the server's quota, kept 10 minutes:
  [`mail-client.md`](mail-client.md) — *Mailbox quota*), `GET /autoconfig?address=` (suggested
  servers, stored nowhere: [`mail-client.md`](mail-client.md) — *Account autoconfiguration*).
  Responses carry `has_password`, never the password. The listing logs in to no server, so
  nothing waits on a mailbox: its `keywords` is null, as in the answer to a change.
  `GET /keywords` says whether each account's server keeps keywords (a Handled keyword), in the accounts'
  order (`[{"account_id", "keywords"}]`): mailroom-core's cached `keywords`, asked of every
  account side by side for 5 s at most, null for one that cannot log in or has not answered (only the
  connection asking is cut then, never the account's other reads and writes). One
  whose server refused the login or could not be reached is not asked again for 5 minutes,
  unless the account changes. MCP's `accounts_list` still carries `keywords`, asked the same
  way. An account may have a `name` (1 to 64
  characters, not blank) and a `colour` (`slate`, `red`, `orange`, `amber`, `green`, `teal`,
  `sky`, `blue`, `violet` or `pink`), each null when unset and given back as stored, so a
  client tells an unnamed account from one named after its login. Responses also carry a
  read-only `display_name`, what to call the account: its `name`, else its login (a body that
  sends it back has it ignored). An account may also name its authentication server,
  `authserv_id` (an RFC 8601 authserv-id: up to 253 characters of an RFC 2045 token, such as
  `mx.google.com`; null when unset, and then no Authentication-Results field is believed for its
  mail). An edit replaces `name`, `colour` and `authserv_id` like the other fields. No
  two of a user's accounts share a name, compared NFKC-normalised, trimmed and whatever their
  case; unnamed accounts share none. Core's `core_0005` repaired any stored duplicates: in each
  user's current settings the first account keeps the name and later ones become unnamed. An
  account's folders and its Run filters switch are the filters' routes ([Filters](#filters)).
- **Checks:** mailroom-core's config models (`core_settings_or_issues`) validate the whole document
  before each save; a refusal is 400 `{"detail": {"code": "invalid_account", "message",
  "issues": [{"path", "message"}]}}`, `path` inside the account. A name another of the user's
  accounts has, on an add or an edit that changes the name, is 409 `account_name_taken` in the
  same shape (its issue at `["name"]`), checked in the same revision as the save; an edit that
  keeps the account's name is never refused for it. A name equal to the account's stored name
  once normalised as above (another case, say) counts as kept. A save racing another is 409
  `accounts_changed` or 503 `accounts_busy`.
- **Limits** (`GET` / `PUT /api/v1/me/limits`, mounted with the mail layer): the signed-in user's
  `send_per_hour`, `max_recipients`, `body_chars`, `attachment_max_mb` and `move_max_mb` (a
  message moved to another account, 25 MB by default), in the same settings document as the
  accounts. A `PUT` replaces them all (a body without `move_max_mb`, from a client older than
  it, keeps the stored one), checked by mailroom-core's models plus the 25 MB attachment cap and
  the 50 MB move cap, every field at fault named at once; a refusal is 400 `invalid_limits`
  with `issues`, a save at the same moment 409 `settings_changed` or 503 `settings_busy`. A stored attachment or move limit above its
  cap reads as the cap. Logged as `limits_changed`. `GET /api/v1/me/limits/defaults` answers
  mailroom-core's defaults, which the web shows beside each limit.
- **IMAP:** everything goes through mailroom-core's connections, implicit TLS or STARTTLS as the
  account says. An account's login test (mailroom-core's `test_login`: a login and logout on a
  connection of its own, each reply bounded by its 10 s probe timeout), the folder picker's
  listing and the dry run use the API's mail pool, with its gates and deadline
  ([Mail client](#mail-client); a dry run's is 30 s, *Filters* below); the worker's runs and IDLE
  watches and the index's sync use the worker's own pool (below). **Connection budget per
  account:** the API's pool (2), the worker's pool (1), and at most 2 IDLE connections, however
  many rule sets: INBOX (or Gmail's All Mail), for the index and the `automatic` rule sets on it
  alike, and the folder viewed last; rule sets on other folders get none (the 5-minute status
  check finds their changes); a server that caps an account's connections
  (Gmail 15, Dovecot's default 10 per user and IP) leaves room for the user's other clients. TLS is verified against the system CAs plus
  `MAILROOM_MAIL_CA_FILE` (the dev mail CA in dev). A failure carries mailroom-core's mail error
  code and fixed message (`auth_failed`, `unreachable`, `internal_host`, `timeout`, `busy`,
  `mailbox_missing`,
  `server_error`, …; an `unreachable` whose certificate did not verify ends with core's fixed
  `CERTIFICATE_DETAIL`, which the web says in the reader's language), or the app's own
  `password_missing` or `secrets_key_missing`; never the server's wording. A folder listing
  answers it by `mail_status` (502 by default, 504 for `timeout`, 429 for `busy`, 404 for
  `mailbox_missing`, 409 for `auth_failed` / `password_missing`), and anything unexpected with
  500 `failed`. Migration `202611121200` rewrote the runs recorded earlier to these codes and
  their fixed messages.
- **Logs:** `account_added`, `account_changed`, `account_removed`, `account_tested` (with
  `outcome`), each with `user_id` and `account_id`, and the changes with `via` (`web`, or `mcp`
  for the MCP server); `account_autoconfig` with `user_id` and `outcome` (the source, or
  `none`); never a login, a host or a password.
- **Removing a user** removes, in the same transaction, the app's rows about their accounts (and the
  senders whose remote content they show and those whose mail they read as text, and the ledger
  of copies their filters moved between accounts) and mailroom-core's (`forget_user`: settings with their
  history, sealed passwords, send log). While a save of their accounts holds them past
  mailroom-core's lock timeout, nothing is removed: 503 `user_accounts_busy`.
- **Known risk — outbound connections:** a login test or a folder listing connects to whatever
  host and port the user entered, so any signed-in user can make the server open a connection
  from its network to any `host:port` (internal services included) and learn from the failure kind
  whether something answered. Accepted because only admin-created users sign in;
  revisit before anyone else can.
- **Sign-in through the provider** ([`mail-client.md`](mail-client.md) — *Sign-in through the
  provider*): off per provider unless `MAILROOM_PUBLIC_URL` and its
  `MAILROOM_{GOOGLE,MICROSOFT}_CLIENT_ID` and `_CLIENT_SECRET` are set. The client secret stays
  in the environment, sent only to the provider's token endpoint. A flow is stored in
  `app.account_sign_in_state` (revision `202612031000`; deleted with its user) under the SHA-256
  of `state`, for 10 minutes, single use, at most 10 a user, with the PKCE verifier. The refresh
  token is sealed as the account's password is; access tokens live in memory only. Logs:
  `account_signed_in` (`user_id`, `account_id`, `provider`, `new`), `account_sign_in_failed`,
  `account_sign_in_refused` (with the `outcome`), `account_token_unavailable`; never a token or a
  code.

### Mail client

What it does and the routes: [`mail-client.md`](mail-client.md). How:

- **Connections** go through mailroom-core's `MailConnections` (imapclient; implicit TLS or
  STARTTLS, verified as above), one per user per API process (`mailroom.mail.pool`, built on
  every instance: the login test and the folder picker use it too), up to two connections per
  account, built on first use from the user's settings and sealed passwords. They
  are logged out after 5 minutes unused, when an account is changed or removed, when its user is
  removed, and when the user's settings are found at a new revision (a change made by another
  process). The lifespan closes them all.
- **Fairness:** a call first passes, in the request's own thread, three gates: the process's (24
  calls holding or waiting at once, well below the 40 request threads, so mail never takes them
  all; one more is 429 `busy` at once), on one account the account's (2, its connections; 4 may
  wait) and the user's (4 calls at once; 8 may wait). The wait is 10 s at most for both together,
  and any more answer 429 `busy` at once. The account's comes first, so calls waiting on one slow
  account leave the user's places to their other accounts. Only then does it take one of the pool's 16
  shared threads, so one user's slow server or burst of requests holds neither the shared threads
  nor more than a few request threads. A gate opens again when the work ends.
- **Deadline:** a call answers 504 `timeout` after 30 s (55 s for a move to another account), and the account's connections in use are
  cut then (mailroom-core's `interrupt`), which ends the work at once and frees them; a call of
  the same user on that account at that moment fails as well (10 s to connect, 30 s for any one
  server reply). An all-accounts search gives each account 12 s to list its folders (and, for
  `has_attachment` or `gmail_query`, to read its capabilities, which can log in even when one
  folder is searched) and cuts the ones still reading their mailbox at 25 s (an account already
  done is left alone, so another call on it goes on): they are `timeout` failures of the page,
  and the rest answer.
- A call that fails unexpectedly answers 500 `failed` and logs `mail_call_failed` (with `call`,
  the event's name) and its traceback; the event's outcome is `failed`. A password that stops
  opening once a call began is `password_missing`, also when mailroom-core reported it as a
  page's `server_error`.
- **Errors** are mailroom-core's codes with their fixed messages, never the server's wording
  (statuses: [`mail-client.md`](mail-client.md), *Errors*).
- Every answer under `/api/v1/mail/` but an image the image proxy serves (`private,
  max-age=86400`) carries `Cache-Control: private, no-store`, whatever its status: a refusal, a 422, the 401 of a missing session and the cross-site 403 too (a middleware
  outside the cross-site check, `mailroom.api.routes.mail.NotStored`).
- **Live updates** ([`mail-client.md`](mail-client.md), *Live updates*; `mailroom.mail.events`):
  each API process opens one psycopg async connection at startup, LISTENs on `mailroom_index`
  and closes it at shutdown (a lost one is opened again after 5 s; what was announced meanwhile
  is not replayed). A notification carries ids only; for a user with a stream open on that
  process the hub reads the folder's row and new rows in a thread, after the commit that
  announced them, and puts the events on each of that user's streams' queues. A stream is an
  asyncio task, not a thread, and holds no database connection while it waits: its interest's
  writes (open, each heartbeat, close) commit at once. The stream registers with the hub when
  its body starts, so a browser gone before that leaves nothing behind, and each heartbeat checks
  its session again: signed out or expired, the stream ends and drops its interest. Limits: 10 streams per user per process
  (one more is 429), a queue of 100 events per stream (a stream behind by that much is closed,
  `mail_events_dropped`), each user's last 50 events kept in the process's memory for a stream
  that connects again (`since`), while the user has one open there and 5 minutes after (never
  written anywhere, gone with the process), a heartbeat comment every 25 s, which keeps a proxy's read timeout
  from closing a quiet stream (it must exceed 25 s) and renews the interest. `X-Accel-Buffering:
  no` keeps nginx from buffering the stream; a host proxy that buffers responses must not buffer
  `text/event-stream` ([`../deploy.md`](../deploy.md)). Uvicorn gives open requests 5 s at a
  stop (`--timeout-graceful-shutdown`), since a stream never ends by itself. Logs:
  `mail_events_dropped` and `mail_events_read_failed` (`user_id`, the error's type) and
  `mail_interest_failed` (`user_id`, the error's type); never a folder, a sender or a subject.
- **Desktop notifications** ([`mail-client.md`](mail-client.md), *Desktop notifications*) are
  the browser's own, shown by the page from the user's own stream (through the service worker's
  registration where there is one): no push service, nothing sent elsewhere; none while this
  browser gets pushes. Push notifications, which reach a device with no tab open, are another thing, opt-in
  per device: *Web Push* below. A notification's text is the sender and subject alone, as plain text. The browser's
  permission is asked only from the Settings' button. Changing the folders logs
  `notification_folders_changed` (`user_id`, `account_id`, how many folders), never a path.
- **Organize calls** (move, archive, trash, flag) check every ref before connecting: a malformed
  one, or one of an account that is not the user's (404) or cannot log in (`password_missing`
  409, `secrets_key_missing` 503), refuses the batch and nothing is written. A call cut at the
  deadline answers `timeout`: the groups done before the cut stay done, and the ones after it are
  refused, not written (its connections refuse every mailbox once the deadline passed); no write
  is retried. The group running at the cut is cut with its connection: with `MOVE` it is done or
  not; without `MOVE` it can be copied but not removed, so after a 504 a client should reload the
  folders rather than repeat the call.
- **Logs:** `mail_folders`, `mail_quota`, `mail_listed`, `mail_searched`, `mail_read`,
  `mail_thread_read` (MCP only), `mail_html_read`, `mail_attachment_read`, `mail_source_read`,
  `mail_print_read`, `mail_text_read`, `mail_filter_draft_read`, `mail_thread_key_read` (a mute),
  `mail_view_listed` (a view's page, `account_id` `*`), each with `user_id`, `account_id`, `via`,
  `outcome` (`ok` or the code) and `duration_ms`; never a subject, an address, a folder name or a
  body. `mail_addresses_suggested` (a recipient field's suggestions) carries `user_id`, `via`,
  `count` and `duration_ms`, never what was typed nor an address.
  `view_created`, `view_changed`, `view_removed` and `views_reordered` carry `user_id` and
  `view_id` (not for a reorder), never a view's name, search or folder. `mail_moved`, `mail_archived`, `mail_junked`,
  `mail_trashed` and `mail_flagged` carry `user_id`, `via`, `account_ids`, `ref_count`, `changed`
  (messages), `groups`, `failed_groups`, `codes` (the failed groups'), `outcome` (`ok`,
  `partial`, `refused`, `failed`, or the code of a refused call) and `duration_ms`: counts and
  codes only, never a folder, a ref, a `Message-ID` or a sender. `mail_bulk_counted` (`POST
  /messages/count`, `matching_count`) is logged as `mail_searched` is; `mail_bulk_acted` (`POST
  /messages/bulk`, and each batch of `matching_act`)
  carries `user_id`, `via`, `account_ids`, `expected`, `done`, `remaining`, `groups`,
  `failed_groups`, `codes`, `outcome` and `duration_ms`, never a search term; `mcp_matching_failed` is a batch of
  `matching_act` that failed unexpectedly, with its traceback.
  `mail_folder_created`, `mail_folder_renamed`, `mail_folder_deleted` and
  `mail_folder_marked_read` carry `user_id`, `via`, `account_id`, `outcome`, `duration_ms` and
  counts only (`rule_sets`, `filters`, `rule_sets_updated`, `messages`); `folder_rule_sets_failed`,
  a rename whose rule sets could not follow, the error's type. Search criteria travel
  in a `POST` body, so access logs (nginx's, the host proxy's) never see them, and the web
  image's nginx logs paths without their query string (a list's `folder`, a search the SPA keeps
  in its URL; [`../deploy.md`](../deploy.md)). A ref is in the path of the message routes, and it
  encodes the account, the folder name and the UID: an access log does see that.
- **Drafts and sends** ([`mail-client.md`](mail-client.md), *Slice C*):
  - **Limits:** the user's `send_per_hour` and `max_recipients`, 50 addresses per field, a body of
    100,000 characters or of 3 MiB of UTF-8 in HTML (a save's own `html` part), a subject
    of 998, 10 new files and the user's `attachment_max_mb` (at most
    25) in total, a 2 MiB original read for quoting. `python-multipart` parses the one multipart
    route (`POST /drafts`, a save or, with `?convert=text`, the switch to plain text); the web image's nginx allows `client_max_body_size 30m` on that exact
    location (repeating its security headers) and the host's proxy needs the same (attachments
    plus 5 MiB for the fields fit it), and the route
    refuses early from `Content-Length`, then at the user's limit as the body arrives, once the
    user is known: FastAPI's own multipart handling reads the body first. A user's fourth save at
    once is `busy` before its body is read, since the mail gates come only after that. Files past
    1 MiB spool to the API container's temporary directory until the body has been read into
    memory, before the save runs.
  - **Execution:** admission runs under the 30 s mail deadline; delivery runs in a `SendRunner`
    (`mailroom.mail.sends`: 4 threads, 2 per user, `busy` before anything is claimed). SMTP
    timeouts: 15 s to connect, 60 s per command, 60 s plus the size at 128 KiB/s for `DATA`, a
    watchdog at 360 s. SMTP uses one connection per send with a verified certificate. At shutdown
    a running send gets 5 s, then its connection is cut.
  - **Storage:** mailroom-core's `core.sends` holds a row per send (a key, a state, the account
    and the result), keyed rows for at least 30 days and key-less ones (an agent's direct send) for a
    day, pruned when the user next sends; claiming counts and inserts under a per-user advisory
    lock.
  - **Logs:** `mail_prefilled`, `mail_draft_saved`, `mail_draft_imported`, `mail_draft_checked`,
    `mail_draft_read`, `mail_draft_found`, `mail_draft_deleted`, `mail_send_requested` and
    `mail_send_finished`, each with `user_id`, `account_id`, `via` (`web` or `mcp`), `outcome`
    (`ok`, the state or the code) and `duration_ms`, and a finished send's `send_id`, `state`, `filed`, `recipient_count` and
    `rejected_count`; `mail_send_not_filed` and `mail_send_not_settled` with their `code`;
    mailroom-core's `server_copy_not_found` with the `account`;
    `mail_receipt_declined` like a read, and `receipt_not_marked` (with `error_type`). Never an
    address, a subject, a body, a filename, a `Message-ID`, a ref or the server's wording.
    mailroom-core produces an audit item for each draft and send (recipients, and a `removed` tag
    on a draft's removal), which goes to the audit trail (below), never to these logs.
- **Audit trail** (`app.audit_record`, `mailroom.audit`): one record per message a write acted
  on or tried to, and per folder created, renamed, deleted or marked read, refused attempts
  included: the item's fields (account, folder, UID, `Message-ID`, sender and recipients in
  clear, the subject's SHA-256, destination, flags, junk, removal, send mode and delivery stage, the
  name and size of each file an agent gave or renamed,
  a deleted folder's confirmed message count, the count a folder's mark read marked, an
  account's match count on a refused bulk call, the rule sets and filters a rename changed) with
  who acted (`user` on the web, `agent` with the MCP `client_id` and `grant_id` or the personal API token's `token_id`, or `filter`, a
  real run, with its `rule_set_id` and `run_id`), the action (`move`, `move_to_account`,
  `archive`, `junk`, `trash`, `flag`, `tag`, `draft_save`, `draft_remove`, `send`,
  `send_cancel` and `send_reschedule` (an agent's cancel or move of a held send: the draft's folder
  and UID), `folder_create`,
  `folder_rename`, `folder_delete`, `mark_folder_read`, `bulk_flag`, `bulk_tag`, `bulk_move`, `bulk_trash`,
  `unsubscribe` (the list's id, the URL's host and the status it answered, never the URL),
  `mute` and `unmute` (the `muted_thread_id`; a mute's folder and UID), `snooze` (the move into
  Snoozed) and `wake` (marked unread and the move back, or `not_found` with the `snooze_id` for a
  message gone from Snoozed; an agent asking for it sooner has a record of its own, at the request
  and before the move, with the `snooze_id`), `vacation_reply` (the reply's send, or why the message got none,
  with its folder, UID and From address),
  `receipt_decline` (the message whose read receipt the user declined; one sent is a `send`),
  or the filter's action as its report names it) and the result. A move to another account is
  recorded in both: the original's record names the `destination_account`, the copy's (in the
  target account) its `source_account` and `source_folder`. A run records each message its report
  lists (the folder as its segments joined by `/`, UID, the sender's address, the date, the
  subject's hash, the filter's id and name), one more record counting those past the report's
  200, and, when the run failed partway, one `run_failed` record naming the filter it failed on,
  which may have acted on some messages; a filter's move to another account is recorded per
  message as it went, refusals included (one refused on its own with its `reason`), and per copy
  in the target account. Never a subject or
  a body. The web's draft saves are
  not recorded (they are the user typing; an agent's are); its explicit deletes and every send
  are. A record is written by the thread that did the work, as the work reports it (an organize
  call's items once its groups are done, so a call cut at its deadline still records what it
  changed), in a transaction of its own; a failure is logged as `audit_write_failed` (counts and
  the error's type) and never changes the write's answer. Records outlive a removed account
  and go with their user; those older than the instance's `audit_retention_days` (*Sign-in*,
  *Instance settings*; 90 days unless set, where it used to be 365) are purged as new ones are
  written, at most once an hour in each process, in a transaction
  apart (`audit_purge_failed` when it fails). `GET /api/v1/me/audit` (mounted with the mail
  layer or filters; `Cache-Control: private, no-store`) lists the user's own, newest first,
  `limit` (1-100, default 50) at a time with an opaque `cursor` (400 `invalid_cursor` for any
  other), filtered by `account_id`, `action`, `actor`, `result` (`failed`: every result but
  `ok`, refusals included) and app, revoked since or not: `grant_id` (one connected app), `client_id`
  (a client, whichever grants it came through; the only one for an external issuer's) or
  `token_id` (a personal API token). What an app set off but did not do itself is not under it: a
  rule set's run it started (the filter's) and the move of a snooze's `wake` (an agent's, with no
  app named; its request for one is under it).
  Each carries the connected app's or API token's name and the rule set's while they
  exist; the web's *Activity* page (`/activity`, with mail, MCP or filters) reads it, its
  filters in the query string (`account`, `actor`, `action`, `result`, and `app`: `grant:`, `token:`
  or `client:` with the id). MCP's
  `audit_list` lists the same ([`mcp.md`](mcp.md)). `GET /api/v1/me/export/audit.csv` (the same
  mount, caches and reach; a token needs `audit_read`) downloads it as CSV, newest first: the
  list's fields (so never a subject, only its hash), the account's login while there is one, `at` in
  UTC and `detail` as JSON, of the days `since` to `until` in the caller's time zone, both included
  (400 `invalid_range`). Streamed by keyset pages of 500, each a transaction of its own, so a slow
  download holds neither memory nor a connection. Text a spreadsheet would run as a formula (an
  app names itself) has an apostrophe before it, also where one splitting on `;`, a tab or a line
  break would start a cell; `detail` escapes its `;` as `\u003b`. Each export, this and the rule sets'
  ([`filters.md`](filters.md#export)), logs `data_exported` with `user_id`, `token_id` and
  `what`, nothing of its content.

### Web Push

Code: `mailroom.push`, `mailroom.api.routes.push`. New-mail notifications to a device with no
Mailroom tab open go through the **browser vendors' push services** (RFC 8030): Google's (Chrome
and the other Chromium browsers), Mozilla's (Firefox), Apple's (Safari) and Microsoft's (Edge).
The browser, not Mailroom, chooses its service; a device gets pushes only once its user turns them
on there, and the instance sends nothing but to the devices so turned on.

- **The key** (`app.push_key`, revision `202611261200`): one row, the instance's VAPID (RFC
  8292) P-256 pair, made the first time it is asked for. The public point is kept in the clear;
  the private scalar is sealed with AES-256-GCM (`mailroom.push.sealed_key`, the format of
  mailroom-core's sealed secrets) under HKDF of `MAILROOM_SECRETS_KEY` with its own `info`
  (`mailroom push key`), the public point bound in as associated data, so a mailbox password's
  subkey does not open it nor it a password, and a private key beside another public key does not
  open. The row is inserted only if there is none (`ON CONFLICT DO NOTHING`) and then read, so the
  API and the worker asking at once make one. Without the secrets key push is off: `GET
  /api/v1/me/push` says `secrets_key_missing`, and subscribing is 503; with another secrets key
  than the one it was sealed under it is replaced (below).
- **Devices** (`app.push_subscription`): per user, a browser's subscription made from one
  session: the endpoint (unique), the browser's `p256dh` and `auth` keys (RFC 8291), a name
  (64 characters at most; at first the session's browser and system), *hide content*, and when
  the push service last took a message or refused one (a short code, never the endpoint). The
  endpoint is a capability URL and the keys are the browser's: kept plain, as the database's other
  rows (a push service also wants the instance's VAPID signature), and never logged or answered;
  logs carry ids only (`push_device_added`, `…_changed`, `…_removed`, `push_key_created`,
  `push_key_replaced`). A device goes with its **session** (signing out, ending it from the
  Settings, an admin's sign-out everywhere, the expired ones swept at a sign-in) and with its user;
  nothing is pushed to one whose session expired.
- **The endpoint is checked** before it is kept, since the worker will POST to it: `https://`, the
  default port, no credentials or fragment, ASCII, at most 2048 characters, a host name (no IP
  literal) that is Google's (`fcm.googleapis.com`, `jmt17.google.com`, `android.googleapis.com`)
  or under `push.services.mozilla.com`, `push.apple.com` or `notify.windows.com`
  (`mailroom.push.endpoints.PUSH_SERVICE_HOSTS`), or one `MAILROOM_PUSH_SERVICE_HOSTS` adds (a host
  refused is logged, the host alone), and that resolves to public addresses only
  (`safe_fetch.is_public_address`). Refusals: 400 `push_endpoint_invalid`,
  `push_service_unknown`, `push_endpoint_private`; `push_keys_invalid` for keys that are not
  base64url, a `p256dh` that is not an uncompressed P-256 point, or an `auth` that is not 16 bytes.
- **Routes** (`/api/v1/me/push`, the session cookie only: no API token reaches them, and agents
  have no way in): `GET` the status and public key, `GET`/`POST …/devices`, `PATCH`/`DELETE
  …/devices/{id}`, another user's device being 404. A session keeps one device: subscribing again
  updates it, a new endpoint replaces it keeping its name and choices, and an endpoint another
  user had becomes this user's afresh. A subscribe may carry the device's `label` and
  `hide_content` (else kept from the device it replaces, or the defaults), the
  `application_server_key` the browser subscribed with (409 `push_key_changed` when it is no
  longer the instance's: checked with the key's row held `FOR SHARE`, so a replacement waits for
  the subscribe or the subscribe sees the new key), and `replaces`, the endpoint its push service
  renewed (the service worker's `pushsubscriptionchange`): that device, when it is the user's,
  gives way with its name and choices (another user's is 404 `push_device_not_found`). 20 devices
  per user (409 `too_many_push_devices`); a body over 8 KiB is 413 `too_large`; an endpoint
  another request keeps taking meanwhile is 409 `push_device_busy`, and a session that ended
  meanwhile 401, the database's own text (which names the endpoint) never logged.
- **A key that no longer opens** (the secrets key changed) is replaced where it is loaded, by the
  API or the worker: with the row locked (`SELECT … FOR UPDATE`) it is opened again, in case the
  other process replaced it meanwhile, and otherwise a new pair takes its place and **every
  device is deleted**, since a browser's subscription is bound to the public key it was made
  with; the web subscribes the browser again. Logged as `push_key_replaced` (a warning, with
  `subscriptions_removed`, a count). An API and a worker given different secrets keys would
  replace each other's key: they must share one.
- **Sending** (`mailroom.push.sender`, the worker's `send_push` job, which takes no mailbox's
  lock nor a queueing lock, so a push never waits for mail nor mail for a push; queued with
  `mailroom.worker.tasks.defer_push` for a user, optionally some of their devices). The job's
  arguments name what it pushes by ids only (`mailroom.push.messages`), never a text the
  notification shows: the payload is built when the job runs, and a retry builds it again. To each
  device whose session is live, the payload (*Payload* below) is encrypted for that browser (RFC
  8291: a fresh P-256 key and salt per message, `aes128gcm` of RFC 8188 in one 4096-octet record)
  and POSTed through `safe_fetch`, its addresses checked again at send time and its host against
  the push services' list again; no redirect followed, 5 s to connect, 10 s to read, 15 s in all,
  the answer read up to 4 KiB. Headers: `TTL: 86400`, `Urgency: normal` (`high` for a test),
  `Topic` when the caller gives one (32 base64url characters at most), `Content-Encoding:
  aes128gcm`, and `Authorization: vapid t=…, k=…` (RFC 8292: an ES256 JWT, `aud` the push
  service's origin, `exp` 12 h ahead, `sub` the contact below). Tested against RFC 8291's
  Appendix A and RFC 8188's Section 3.1 examples, byte for byte, and RFC 8292's example token.
- **Answers**: 2xx sets the device's `last_ok_at` and clears its error; 404 and 410 delete the
  device (the browser dropped the subscription); 429, 5xx, a timeout, a failed connection or a
  host that does not resolve are tried again by a job of that device's own, 4 sends in all, after
  `Retry-After` (seconds or a date, kept within 5 s and 15 min) or else 30 s, 2 min and 8 min,
  then recorded; anything else (400, 401, 403, which is likely a VAPID key other than the one
  the browser subscribed with, 413), a redirect, a private address or a host no longer listed is
  recorded at once. A record is `last_error` and `last_error_at`, a short code (`http_403`,
  `timeout`, `redirect`, `address`, `service_unknown`), never the endpoint or the answer. One
  device's unexpected failure is recorded as `internal` and the others are still sent, their
  retries still queued.
- **The contact** (`sub`): `MAILROOM_PUSH_CONTACT`, a `mailto:` or `https:` URI, else the
  instance's own origin when `MAILROOM_PUBLIC_URL` is `https://`, else none (some push services
  refuse a token without one).
- **Payload**: compact JSON `{"kind", "title", "body", "tag", "url", "hidden", "data"}`
  (`mailroom.push.payload`), `kind` `test`, `new_mail`, `new_mail_summary` or `clear`, `url` a
  path of the app's. A device
  with *hide content* gets `hidden: true`, an empty title and body and no `data`: never a sender
  or subject (but a `clear`, whose `data` is only the tags of notifications it shows already). Kept within 3993 octets (a 4096-octet message less the header, the delimiter and
  the tag): `data.preview` is cut first, then the body, then the title, each ending with `…`.
- **Test push**: `POST /api/v1/me/push/devices/{id}/test` (or `…/devices/current/test`, this
  browser's), the session cookie only, 5 per user per minute (429 `push_test_limited`), 409
  `push_device_signed_out` for a device whose session expired: 202 with the job's id, the device
  and `queued_at`; the outcome is the device's `last_ok_at` or `last_error_at` in the devices list
  once later than that.
- **New mail** (`mailroom.push.new_mail`; behaviour in
  [`mail-client.md`](mail-client.md#push-notifications)). **Candidates**
  (`app.push_candidate`, revisions `202611261400` and `202612082000`): the index's sync records
  the new mail of each
  batch it stores, in the same transaction, after the rule sets it woke, in a savepoint that never
  fails the sync (`push_candidates_failed`, the exception's type only), and only for a user with a
  device whose session is live: account, folder, UIDVALIDITY and UID, the Message-ID's SHA-256,
  Gmail's `X-GM-MSGID`, the arrival time on the server, the runs it waits for and its state; never
  a sender, subject or Message-ID in clear (but for a message off the index: its sender's name and
  address and subject, 500 characters each, and its preview, 200, as settling fetched them, for
  its push). Who made an
  arrival comes from the record of the app's own changes (`mailroom.filters.own`), which keeps
  the web's and an agent's arrivals for a user with such a device even without the filters
  feature or an automatic rule set: they are not recorded. The rule folders' check (every 5
  minutes, `check_rule_folders`) watches the chosen folders the index does not keep for such a
  user: STATUS's UIDNEXT against its last look (`app.rule_folder_status`; a first look records
  nothing), the newest 20 new UIDs fetched under EXAMINE, recorded as a sync's
  (`push_folder_fetch_failed`, the error's code, when the fetch fails). A snoozed
  message brought back is recorded by `wake_snooze`. **Settling**: a candidate waits for the runs
  on its account not yet started when it was found, of the rule sets on its folder (on Gmail, its
  labels' folders), and for every run they woke (`filter_run.woken_by`) or a mark of theirs still
  waits to queue (`wake_rule_set`), and for a run still open on a folder they changed that a
  deeper chain had waiting (it takes no `woken_by` from them; added to the candidate's runs), at
  most 10 minutes (`MAX_WAIT`). The worker's
  `settle_new_mail` job settles an account's, under the mailbox's lock and behind the syncs the
  runs queued: queued at once for a candidate with nothing to wait for, at the end of every run,
  and by `settle_new_mail_later`, 2 minutes after candidates are recorded and again, with its
  first commit, by every settle that finds some waiting (no mailbox lock while it waits), so that
  a run that never ends its own way (a worker stopped) or a settle that fails loses none; one still
  waiting 16 minutes after it was found (`STALE`) is done without a push, never news of old mail. **At send** a candidate is looked for on the index where it was, else by
  its arrival time and Message-ID's hash among its account's indexed rows (on Gmail by
  `X-GM-MSGID`); else, where it was found when that folder is off the index, and in a chosen
  folder off the index a run moved mail into, among the UIDs its moves landed (COPYUID), 20 at
  most per candidate, one fetch per folder under EXAMINE; a candidate without a Message-ID is
  followed only where it was found. Then the choice, `\Seen` and the muted threads decide.
  Each push is a `send_push` job naming the message by ref (`new_mail`) or the folder and a count
  (`new_mail_summary`), at most 3 messages and one summary per folder and settling; the payload
  is read from the index when it runs: the sender's name as the title, the subject as the body,
  `data` the account, folder, ref, sender's name and address and subject (120 characters each)
  and the preview (the index's snippet, when there is one),
  `tag` `mailroom:<ref>` (the desktop notification's own, hashed past 64 characters), `url` the
  web's `/mail?account=…&folder=…&message=…`; nothing once the message is read or gone. A message
  in a folder off the index is pushed with the sender, subject and preview its candidate keeps (the job
  names the candidate by id). Candidates go a day after they
  were found (pruned by `dispatch_index`), with their account or user; a decided one stays so
  long to keep the same message from being pushed twice. Logs: `push_new_mail_settled` (counts),
  `push_follow_failed` (the error's code), ids only.
- **Cleared** (`mailroom.push.cleared`; behaviour in
  [`mail-client.md`](mail-client.md#push-notifications)): a candidate pushed one by one keeps the
  ref and folder it was pushed as and when it was cleared (`pushed_ref`, `pushed_folder`,
  `cleared_at`, revision `202612082020`, a partial index on those still shown). Each change the
  index announces (`index.writes.notify`, in the writer's transaction, in a savepoint) on an
  account with one still shown queues the worker's `clear_pushed` (one waiting per account, no
  mailbox lock), as does each settle that pushed; it reads the index and pushes `clear` with the
  tags of those read, gone or Handled since (40 a push). A `new_mail` push of one cleared already
  shows nothing. Log: `push_cleared` (ids and a count).
- **Logs** (`mailroom.push.sender`): `push_sent`, `push_retry` (with `retry_after`),
  `push_error`, `push_gone`, each with `user_id`, `device_id`, `attempt` and the short `code`;
  `push_failed` with the error's type alone (its text may name the host);
  `push_skipped` without the secrets key. Never the endpoint, the keys, the token or the
  payload; httpx's own logger, which names each URL it requests, is kept at warnings.

### Mail index sync

What the index is: [`mail-client.md`](mail-client.md) — *Index*. The worker ([Filters](#filters))
keeps it, with `mail`:

- `dispatch_index`, a periodic task every 5 minutes, queues `sync_account(user_id, account_id)`
  for every account of every user (`queueing_lock` `index_account:<user id>:<account id>`). That
  job lists the account's folders (no STATUS), gives each one first seen its row and deletes the
  rows of folders no longer listed (a rename is a folder gone and one first seen), then queues one
  `sync_due_folders(user_id, account_id, folder_ids)` (`queueing_lock`
  `index_turn:<user id>:<account id>`), the turn, for all the folders on the index that are not
  `ready` or were last synced 5 minutes ago (4 minutes early: a folder is synced behind the
  account's listing and its other folders, yet is due at the next turn). While an earlier turn
  still waits, it goes on instead of a new one, so a turn longer than 5 minutes reaches its last
  folders.
- A turn goes through its folders one after the other in shares of about 5 seconds, each a job that
  queues the rest as the next: past its time a share begins no other folder, and no other batch of
  the folder it is on. It passes over a folder synced, switched off or gone meanwhile, and leaves
  one with more to fetch to a `sync_folder(user_id, account_id, folder_id)` (`queueing_lock`
  `index_folder:<folder id>`) of its own. A folder IDLE, a write of the app, a held send or a
  filter run asks for is a `sync_folder` too, which keeps to the same time.
- A refresh ([`mail-client.md`](mail-client.md) — *Index*) is one `refresh_folders(user_id,
  account_id, folder_ids, refreshes)` per account, queued by the API, gone through in shares as a
  turn is but whenever its folders were last synced, INBOX first. One waits per account at most
  (`queueing_lock` `index_refresh:<user id>:<account id>`): one asked meanwhile adds its folders to
  it, ahead of those there, and `refreshes` keeps which folders each refresh still awaits. The id
  comes from the folders, so asking for the same ones again goes on with the same refresh; it runs
  while a job awaiting folders for it waits or runs. A folder that fails on its account
  (`unreachable`, `internal_host`, `timeout`, `auth_failed`, or the app's own codes) ends the account's share of it. Its limit, 12 a minute per user, is in memory, per process. Logged as `mail_refresh_asked`
  (`user_id`, how many accounts and folders).
- All of these take the mailbox's `lock`, so one folder of an account syncs at a time, between its
  rule set runs. The routine ones (`sync_account`, the turn, a folder's later jobs) are queued at
  priority -1, a refresh's first share at 1, every other job at 0 (its later shares too, so that
  one of many folders holds nothing back): a sync asked for, a filter run and a vacation reply go
  ahead of the routine ones and wait at most for the share under way. A sync asked for while the folder's routine one
  waits raises that one's priority.
- A folder's job surveys it under EXAMINE (UIDVALIDITY, UIDNEXT, HIGHESTMODSEQ and the UIDs since
  the age limit's day, SINCE), deletes the rows whose UIDs it no longer lists (expunged, or older
  than the limit), and fetches the UIDs the index lacks newest first, 500 a batch, half a second
  between batches, each batch committed (the folder's counts with it, the first sync's progress).
  A batch that fails other than on the mailbox is fetched again one message at a time; a message
  that still fails is skipped (its UID and the exception's type logged), stays readable live, and
  holds up no other. It fetches what its 5 seconds allow (one batch at least, 20 at most), then
  queues the next job behind the others, so one large folder takes turns with them.
- Only the job that ends the pass compares the flags, read after its batches when more than one
  was missing: those changed since the stored
  HIGHESTMODSEQ where the folder has mod-sequences (CONDSTORE `CHANGEDSINCE`), else every
  message's (`UID FETCH 1:* (FLAGS)`); on Gmail each message's labels with them (`X-GM-LABELS`,
  whose changes Gmail counts as mod-sequence changes), so a message archived or labelled elsewhere
  leaves or joins its views. It then stores UIDNEXT, HIGHESTMODSEQ and the age limit's day, and
  marks the folder `ready` with `last_synced_at`. A UIDVALIDITY that changed drops the folder's
  rows and builds them again (`syncing`).
- With `filters`, a batch's new mail (UIDs from the last pass's UIDNEXT on, the ledger's left out)
  and the flags and labels that changed on stored rows wake the `automatic` rule sets they
  concern, in a savepoint of the transaction storing them, as the vacation replies are queued: a
  wake that fails is logged (`rule_set_wake_failed`, its type) and costs the sync nothing. What
  the app did itself is told apart first, from `own_change`
  ([`filters.md`](filters.md#automatic-rule-sets)). After them the batch's new mail is recorded
  for the push to the user's devices, in a savepoint likewise (*Web Push*, *New mail*).
- Each write locks the folder's row and stops if the user switched it off meanwhile. A mailbox
  failure marks the folder `failed` with its code (or the app's `password_missing` /
  `secrets_key_missing`), anything unexpected with `failed`, its exception's type logged; the
  next turn tries again. The sync never changes mail: every read is under EXAMINE. On Gmail only
  All Mail has a row, so only it is synced.
- The API queues `sync_folder` too, in its own transaction, for a folder one of its writes left
  unsure or that a send or a draft wrote to, and the worker for the folders a held send wrote to
  ([`mail-client.md`](mail-client.md) — *Index*, the app's own writes).
- Each commit of a job that changed the folder's rows (removed, flags, a batch stored) or its
  state (`syncing`, `ready`, `failed`) calls `pg_notify` on `mailroom_index` in that transaction,
  so the API's live updates hear of it once it commits; rows removed or flags changed before a
  job's only batch wait for that batch's.

### Filters

What they do and the route list: [`filters.md`](filters.md). How:

- **Storage** (schema `app`): `rule_set` (by `user_id` and the account's id in schema `core`),
  `filter` (`position` unique per rule set, deferred so a reorder swaps freely; `spec` as
  the filter engine's `load_filter(spec).to_spec()` gives it back), `filter_run`,
  `filter_match_day` (a filter's real-run matches per UTC day, added to by the worker as a run
  finishes), `muted_thread` (by `user_id` and account id; its Message-IDs as `jsonb`, 200 at
  most, and Gmail's thread id), and `rule_set.kind` (`user`, or the account's one hidden `mute`
  rule set, a partial unique index), `rule_set.disabled_reason` (why the app turned it off),
  `transfer_ledger` (the copies a filter's move to another account made, and the messages a
  snooze brought back, keyed by user, account, folder, UIDVALIDITY and UID, a snoozed one's
  Message-ID hash with it: the loop guard; 90 days, a folder's entries dropped when its
  UIDVALIDITY changes), `own_change` (what Mailroom itself changed in a folder, by ids and
  Message-ID hashes only, for the index's sync; 15 minutes, pruned by `dispatch_scheduled`),
  `rule_folder_status` (by user, account and folder: what the last status check read).
  Removing an account removes its rule sets, muted threads, ledger entries, own changes and
  folder statuses,
  and the runs on it of the rule sets for all accounts, and turns off the user's other rule sets
  moving to it; a rule set's removal removes its filters and runs; removing a user removes all of
  theirs, with their accounts. Each rule set keeps its newest 100 runs, and every run still queued
  or in progress, and its filters' match days of the last 30, pruned as runs are. A report is stored
  without NUL characters (`jsonb` refuses them; a header may decode to one).
- **Suggestions** ([`filters.md`](filters.md#suggestions)): `triage_signal` rows are written
  beside the audit records of the user's organize calls (`mailroom.audit.AuditTrail`), in a
  transaction of their own whose failure is logged as `triage_signal_failed` (counts and the
  error's type) and never changes the call's answer. The worker's `suggest_filters` job (a
  queueing lock per user) computes a user's suggestions from them and the mail index with plain
  SQL counts, no model; `dispatch_suggestions` queues it nightly for every user who learns, and
  purges signals past `audit_retention_days`. A new suggestion is announced on the index's
  notification channel, so the user's open streams get a `suggestion` event (its id only).
  Removing an account removes its signals, suggestions and dismissals; removing a user, all of
  theirs.
- **The folder picker's** `GET /accounts/{id}/folders` lists through the mail service, as MCP's
  `folders_list` does: the selectable folders, each split on its own delimiter, without counts.
- **Refusals** are 400 `{"detail": {"code", "message"}}`: `invalid_spec` (the filter engine's
  `SpecError` text, or the JSON Schema's or the regular expression's complaint, compiled with
  `regex` as the filter engine matches it), `invalid_rule_set` (an `interval_minutes` exactly when
  `scheduled`), `invalid_order` (not every filter once), `too_many_filters` (a rule set holds 100
  at most), `run_filters_off`, `rule_set_disabled`; 409 `run_pending`.
- **Regular expressions** are matched by the filter engine with the `regex` package, each match bounded
  by its match timeout (`DEFAULT_MATCH_TIMEOUT`, 1 s per message, process-wide): a pattern that
  backtracks past it raises `MatchTimeoutError`, which fails the run with `match_timeout`.
- **Dry run** (`POST /rule-sets/{id}/dry-run`), synchronous: the enabled filters, wrapped for
  the rule set's marker, run through the filter engine's `Folder.run(dry_run=True, newest=500)`
  (read-only select, every search bounded to the folder's newest 500 messages) on the user's
  connections from the API's mail pool, under its gates and a 30 s deadline (`MailPool.call`):
  past it, the user's connections to the account in use are cut and the answer is 504
  `dry_run_timeout`. It holds one of the account's two API connections meanwhile. A pattern out of
  time is 400 `match_timeout`. The folder path is joined with the delimiter the server reports.
  Mailbox failures answer by `mail_status`: 502, 504 `timeout`, 429 `busy`, 404
  `mailbox_missing` for a folder that is not there, 409 `auth_failed` / `password_missing`; 503
  `secrets_key_missing`; a line break in a search value is 400 `invalid_argument`. A dry run
  executes no action, so a move's refusals (a missing folder, Drafts or Sent, no Trash) show only
  in a real run. Any other failure is 500
  `run_failed`, its exception's type name only. Either way the run joins the history. One dry run
  per user at a time, across API processes: a session advisory lock on a connection of its own,
  taken with `pg_try_advisory_lock`; a second one meanwhile is 429 `dry_run_busy` and not
  recorded.
- **Queueing a run** — Run now (`POST /rule-sets/{id}/run`, 202), the scheduled dispatcher, new
  mail — inserts a queued `filter_run` (no `started_at`) and, in the same transaction, the
  procrastinate job `run_rule_set(run_id)` with `lock` `mailbox:<user id>:<account id>` (one job
  per mailbox at a time) and `queueing_lock` `rule_set:<id>:<account id>`, with the folder's key for a rule set
  on chosen folders (one waiting run per rule set and mailbox, or folder: a
  trigger meeting a waiting run adds nothing, as that run will see the same mail).
- **The worker** (`mailroom/worker/`) runs nothing for an account whose Run filters is off, nor for
  a disabled rule set:
  - `run_rule_set` checks both again when it starts (else the run's error is `run_filters_off` or
    `rule_set_disabled`), commits `started_at`, runs the enabled filters (wrapped for the marker)
    through the filter engine's `Folder.run_into`, on the user's connections leased from the
    worker's mail pool, with no transaction open, and records `finished_at`, the report and the
    error (the filters finished so far kept). A mailbox failure is `<code>: <message>`,
    mailroom-core's code and fixed message. A pattern out of the filter engine's match timeout is
    `match_timeout`, logged by its exception's type only (its text quotes the pattern); anything
    unexpected is `run_failed`, its exception's type name only. A move that copied messages but
    could not remove them (no MOVE, the removal refused) is `copied_not_removed`, and the run
    turns its rule set off (`enabled` false, its `disabled_reason` set, logged as
    `rule_set_turned_off`), since every trigger would copy them again; the engine's searches also
    skip messages marked `\Deleted`. So does a move to another account that left a message in
    both (`in_both_accounts`). Such a move's target is the run's `RunTargets` (checked again, the
    user's move cap), its copies written to `transfer_ledger` before their originals go, on the
    run's session, which commits each step; every run passes the engine the ledger's UIDs of its
    folder to skip, read again before each filter.
    A run removed meanwhile (with its rule set or account) is left alone. A run whose job is
    neither waiting nor running when the worker starts (its worker stopped during it) is closed
    with the error `interrupted`.
  - A mark that wakes an `automatic` rule set ([`filters.md`](filters.md#automatic-rule-sets))
    defers `wake_rule_set(rule_set_id, account_id, woken_by, depth)` 10 s later, without the
    mailbox's `lock` (waiting, it would hold back every later job of the mailbox) and with the
    `queueing_lock` `wake_rule_set:<id>:<account id>`; it queues the run if the rule set still
    runs there. Mail arriving deletes the waiting one, in the transaction queueing the run.
  - `dispatch_scheduled`, a procrastinate periodic task every minute, queues each runnable
    `scheduled` rule set whose last scheduled run was queued at least `interval_minutes` ago
    (30 s early, for the minute's start), or never, and deletes the expired `own_change` rows.
  - `dispatch_rule_folders`, a periodic task every 5 minutes with `filters` or `mail`, queues
    `check_rule_folders(user_id, account_id, idle)`, with `filters` for each account with a
    runnable `automatic` rule set, and with `mail` for each account with notification folders of a
    user with a push device whose session is live (the check watches those off the index for the
    push: *Web Push*, *New mail*), with the mailbox's `lock`, the `queueing_lock`
    `rule_folders:<user id>:<account id>` and the routine priority; the IDLE watch on INBOX off
    the index queues it too (`idle` true, at the asked priority; `marked` true too when it heard a
    FETCH of flags but `\Recent` alone, without new mail, or one without flags when none carried
    any, which on a server without CONDSTORE is INBOX's mark of unknown kind). On the worker's
    pool it lists the
    account's folders and asks STATUS (UIDVALIDITY, UIDNEXT, HIGHESTMODSEQ with CONDSTORE) of each
    rule set's folder the index does not keep, at most 1000 new UIDs told apart, and keeps what it
    read in `rule_folder_status`; with `idle`, a Gmail folder All Mail's index stands for queues
    All Mail's `sync_folder`. An account that cannot log in, or whose server fails, waits for the
    next one (`rule_folders_check_failed`, with `error`: the code, or the exception's type).
  - The **IDLE supervisor**, a thread of the worker process, keeps one mailroom-core `IdleWatch`
    per (user, account, folder) it wants, at most 2 per account: INBOX, when it is on the index
    (with `mail`; on Gmail, which has no INBOX row, All Mail, by its row's role) or a runnable
    `automatic` rule set runs on it (with `filters`, an all-accounts one's included), and with
    `mail` the indexed folder a browser viewed last (`app.mail_view_interest`: user, account,
    folder, `expires_at`, written by the API; a view's folders all held until the same time, the
    first by path watched; a Gmail label is All Mail's, and a folder off the index has nothing to
    keep fresh). INBOX wanted by both has one watch doing both; on Gmail with
    All Mail indexed, All Mail's watch stands for INBOX. Rule sets on other folders have no watch:
    the status check above, or the index's turn, finds their changes within 5 minutes. Watches run on mailroom-core's connections
    (implicit TLS or STARTTLS as the account says) from the worker's own mail pool (`Mailboxes`:
    one connection per account, 15 s to connect, 120 s per reply, 60 s to wait for the account's
    connection; no gates, no deadline).
    A watch looks the server's delimiter up on the pool's connection (its login failing there with
    the app's code) under a lease held only for that and for building the watch, so the pool logs
    that connection out once unused; the watch itself idles on a connection of its own, outside
    the pool, selected read-only. Every 30 s, and at once on each notification on Postgres's
    `mailroom_interest` channel (the API announces a viewing interest there; the supervisor
    LISTENs on a psycopg connection of its own, opened again 30 s after it is lost), the
    supervisor deletes the expired interests and starts and stops watches to match the rule sets
    (a rule set disabled, moved off INBOX or no longer `automatic` drops the watch it alone
    wanted), Run filters and the index, restarts one whose account's IMAP server (host, port, TLS mode),
    login or password changed, and starts again one that died (its first connection failed, or
    the server refused the login, has no such folder or cannot IDLE: mailroom-core's code and
    fixed message): at once, then after 30 s, doubling up to 30 min while it keeps failing
    without reaching its folder; each new reason is logged once. A watch that loses its
    connection reconnects by itself, backing off from 5 s to 5 min. Any change (EXISTS, any
    FETCH, of flags or only of a MODSEQ or Gmail labels, EXPUNGE) and every (re)connection of a
    watch (for what came while unwatched) queues the indexed folder's `sync_folder` (one waiting
    per folder: its `queueing_lock`), which wakes the `automatic` rule sets on it; on a folder
    off the index (INBOX), `check_rule_folders` for its account. The IDLE connection itself never acts. Filter edits
    need no restart: each run loads them, and a watched folder's reactions follow the rule sets
    and the index without one. The index's other folders keep the 5-minute resync.
  - The **mail index's sync** runs in this worker too, with `mail` and without filters:
    [Mail index sync](#mail-index-sync).
  - **Held sends** run here too, with `mail`: `send_draft(scheduled_id)`, deferred with
    `schedule_at` in the transaction that writes its `app.scheduled_send` row, without the
    mailbox's `lock` (waiting for its time, it would hold back every later job of the mailbox; a
    send goes alongside them, as the API's does), sends the draft through mailroom-core's send
    gate on the user's connections from the worker's pool, its SMTP sender built as the API
    builds it
    ([`mail-client.md`](mail-client.md) — *Send state machine*). Logged as `mail_scheduled_send`
    (with `account_id`, `scheduled_id` and `outcome`: `ok`, `gone` or the row's code, `internal`
    for an unexpected error, logged as `mail_scheduled_send_broke` with its type); the API
    logs `mail_send_scheduled` and `mail_send_unscheduled`.
  - **Images fetched on arrival** too, with `mail`: the index's sync queues
    `note_images(user_id, account_id, ref)` per new message in the transaction storing it, at the
    index's routine priority under the mailbox's `lock`, so behind the filter runs; it writes the
    message's images down in `app.remote_image_copy`, once more after 5 minutes (without the
    `lock`) when the mail server did not answer. `fetch_images`, one at a time for the whole
    instance and off the mailboxes' locks, fetches those due, 6 at once, the users in turn, in shares of 20 seconds
    (logged as `arrival_images_fetched`, with how many were `kept` and `failed`); the index's
    5-minute dispatcher queues it for the retries and drops the copies past their time
    ([`mail-client.md`](mail-client.md#images-on-arrival)).
  - **Snoozes** come back here too, with `mail`: `wake_snooze(snooze_id)`, deferred with
    `schedule_at` in the transaction that writes its `app.snooze` row, without the mailbox's
    `lock` (as `send_draft`), moves the message back on the user's connections from the worker's pool
    ([`mail-client.md`](mail-client.md#snooze)); a wake that failed is deferred again 15 minutes
    later. Logged as `mail_snooze_woken` (with `account_id`, `snooze_id` and `outcome`: `ok`,
    `gone`, `missing` or the code); the API logs `mail_snooze_held` and `mail_snooze_woken_now`.
  - **Vacation replies** go from here, with `mail`: an index sync's new rows in INBOX queue
    `vacation_reply(user_id, account_id, ref)` in the transaction storing them, one waiting per
    message, with the mailbox's `lock`, while the account's reply is on; the job checks the
    message's header fields and sends the reply through mailroom-core's send gate as the user
    ([`mail-client.md`](mail-client.md#vacation-reply)). Logged as `mail_vacation_reply` (with
    `account_id` and `outcome`: `ok`, `off`, `gone`, or why it got none); nothing of the message.
  - Jobs run 4 at a time (synchronous tasks, each on a thread); besides being notified of new jobs,
    the worker looks for them every second, so a run held back by its mailbox's lock starts within
    a second of the lock freeing. One worker process (below): a second would watch every folder
    twice, so it exits.
  - SIGTERM or SIGINT: procrastinate gives the jobs in progress 60 s, then the watches are stopped
    (an idling watch within about a second, its logout within 5 s; the supervisor waits 10 s at
    most for them all, and one still connecting ends on its own and acts on nothing), then the
    worker's mail pool is logged out.
- **A run's `result`** is the filter engine's folder report, each filter's entry with its `filter_id` and
  the spec as stored; a dry run's adds `limited_to_newest` (null when the whole folder was looked
  at). A real run keeps the first 200 matched messages per filter, with `matched_total` when there
  were more; when it fails part way, `result` holds the filters finished before the failure and
  `error` repeats the failure. `error` is `<code>: <message>`.
- **Logs:** `rule_set_added`, `rule_set_changed`, `rule_set_removed`, `filter_added`,
  `filter_changed`, `filter_removed`, `filters_reordered`, `dry_run` (with `outcome`),
  `run_requested` and `run_filters_changed` (with `account_id`); from the worker
  `mail_index_synced` (when a job changed anything: with `account_id`, `folder_id`, `rebuilt`,
  `fetched`, `removed`, `flags_changed` and `more`), `mail_index_sync_failed` (with `error`, the code),
  `mail_index_listing_failed` and `mail_index_folders_gone` (never a folder's path), `run_queued` and
  `rule_set_run` (with `account_id`, `trigger` and `outcome`: `ok`, the error's code, or `gone`) and
  `match_count_failed`, `thread_join_failed`, `ledger_write_failed` and `rule_set_wake_failed`
  (with `error`, the exception's type), `rule_set_turned_off` (with `reason`, its code),
  `run_chain_stopped` (with `depth`; `run_queued` has `cause`, `woken_by` and `depth` too),
  `rule_folders_check_failed` (with `error`);
  `thread_muted` and `thread_unmuted` (with `account_id` and `muted_thread_id`, never an id of
  the message); with `user_id`
  and `rule_set_id`, `filter_id` or `run_id`, and from the API `via` as for accounts; never a spec
  or a message.

## Data persistence & schema migrations

- All app tables live in PostgreSQL schema **`app`** (`Base.metadata` schema). Alembic's version
  table is **`app.alembic_version`**, so mailroom-core's history (schema `core`) can share the
  database without either seeing the other's. `alembic/env.py` creates the schema before Alembic
  writes its version table; autogenerate only looks at `app`.
- **procrastinate**'s tables live in schema **`procrastinate`**, out of autogenerate. A revision
  applies procrastinate's own `schema.sql`, frozen beside it (`alembic/versions/sql/`); a later
  procrastinate release, whose minor `pyproject.toml` bounds, comes with a revision applying its
  migration files. The worker's connections put that schema on their `search_path`.
  `delete_old_jobs`, a periodic task every hour, deletes the jobs that ended over 7 days ago
  ([`operations.md`](operations.md) — *Finished jobs*), logged as `old_jobs_deleted` with how many.
- mailroom-core's tables live in schema **`core`**, under its own Alembic history and version
  table (`core.alembic_version`). Everything that migrates (API startup, `mise run migrate`,
  `reset-db`, the test databases, `check-migrations`) runs mailroom-core's `migrate` first, then
  the app's history, so app revisions may rely on `core`.
- In production the database and role are **`mailroom`**. The mail index's revision creates the
  `pg_trgm` extension (trusted: the role needs `CREATE` on the database) in schema `app` unless
  the database has it already; its downgrade drops it only from `app`.
- Revisions are **timestamped** (`YYYYMMDDHHMM`, file `<rev>_<slug>.py`) and form one linear chain.
- Every revision **downgrades**: `mise run check-migrations` runs upgrade → downgrade base →
  upgrade on a scratch database, locally and in CI.
- The API migrates at startup (`MAILROOM_RUN_STARTUP_MIGRATIONS=1` in the image and in dev), schema
  `core` first; run a
  single API worker, or migrate externally before scaling. The worker **never** migrates: it waits
  until the database is at its head, then starts.
- **One worker process** at a time: it holds a session advisory lock, and a second one exits. At
  start it marks failed every job still `doing`, which a stopped worker left (its `lock` would hold
  back every later job with the same lock), and queues `send_draft` again for every held send,
  and `wake_snooze` for every snooze, whose job is neither waiting nor running. Stopping, it
  gives running jobs 60 s, then aborts them.
- **Connections:** the PostgreSQL server may be shared with other apps under one
  `max_connections`, where a connection past what is free is refused (`remaining connection slots
  are reserved`). So each engine's pool is fixed, without overflow: a burst waits for a pooled
  connection (30 s at most) rather than opening more. The API's engine keeps 8, the worker's 6
  (more than its 4 jobs at once, each holding a session while its account store takes one more:
  a worker whose pool is not starts no jobs and exits 1); `MAILROOM_DATABASE_POOL_SIZE` and
  `MAILROOM_DATABASE_MAX_OVERFLOW` set both. Besides, the API has its `mailroom_index` LISTEN
  connection, and the worker its advisory lock's, its IDLE supervisor's LISTEN, procrastinate's
  LISTEN and procrastinate's pool (1 to 4, back to 1 after 10 idle minutes): at most 9 and 13,
  22 an instance. A request's caller lookup gives its connection back before the route runs, the
  route taking one again for its own statements. A route never asks for a second connection
  while its session holds one, which a burst of such routes could turn into each waiting on the
  others until the pool's timeout: it loads the user's accounts before its own reads (before a
  row lock most of all), and ends its reads (`release_connection`) before the app context's
  store, a session of its own or a mail server. The API tests hold every route to it
  (`tests/support/held_connections.py`).
- An unmerged branch's migrations are edited in place, never followed by a fixing migration;
  merged revisions are immutable.

## Structured logging

Logs go to stderr: JSON lines in production, one human-readable line per record in development
(`MAILROOM_LOG_FORMAT`, `MAILROOM_LOG_LEVEL`). mailroom-core's records (`mailroom_core.*`, the
filter engine's from WARNING) and procrastinate's take the same handler, with their fields (account,
folder, mapped code). procrastinate's are kept from WARNING (`MAILROOM_PROCRASTINATE_LOG_LEVEL`),
a job retry raised to WARNING from its INFO: no line per job, only retries and failures. Every HTTP request gets an `X-Request-ID` (accepted from the client when sane)
carried on each record. Never log message subjects, bodies or secrets in
clear (hash them, as mailroom-mcp's audit does).

## Automated testing

- **Backend:** pytest against real PostgreSQL (`TEST_DATABASE_URL`, loopback and `_test` only unless
  `MAILROOM_INTEGRATION_TESTS_ALLOW_ANY_DATABASE=1`). The coordinator migrates `mailroom_test`; each
  xdist worker clones it. A test that writes goes through the `db_session` fixture: one outer
  transaction rolled back afterwards, the code under test committing to savepoints; `api_client`
  binds the routes to it. The mail tests (REST, MCP, dry runs, the worker's runs) need a Dovecot and
  a Mailpit and skip without them: `mise run test-backend-mail`, which runs mailroom-core's tests
  too, starts throwaway ones (`scripts/test-mail.sh`), whose certificates they trust; against the
  dev mail backends (`MAILROOM_MAIL_CA_FILE` set) they verify TLS as production does. CI runs them
  on the same detached steps as mailroom-core's.
- **mailroom-core** runs its own pytest from `backend/core`, on parallel workers: each has a
  Postgres template of its own, and each test mailboxes of its own (`unique_user`). Its mail tests
  need a Dovecot and two Mailpits (implicit TLS, STARTTLS) and skip without them: `mise run
  test-core-mail` starts throwaway ones (`scripts/test-mail.sh`), apart from the dev mail backends;
  CI runs them as detached steps. Both test Dovecots take `dev/dovecot-test.conf`'s overrides (the
  special-use folders, a login limit above what the parallel workers open, no delay after a failed
  login, IDLE's recheck every second).
- **Web:** Vitest; `*.node.test.ts(x)` in bare Node, everything else in jsdom with
  `src/test/setup.ts`, which stands `src/test/fake-virtualizer.ts` in for TanStack Virtual (jsdom
  lays nothing out): every row is rendered, and `scrollListToEnd` reads the next page. It also gives
  ranges and the document the empty measures ProseMirror asks for. Test by accessible role and
  label. Test files share their worker's modules and page, so a file undoes what it changes (stubbed
  globals, fake timers, a store's state, `<html>`'s attributes); the ones that mock a module or
  reset the registry get a module graph of their own (`ISOLATED_TEST_FILES` in
  `web/vitest.config.ts`, found from their source).
- **One suite at a time:** the `mise run test-*` tasks go through `scripts/one-suite.sh`: one lock
  per user of the machine, whichever checkout they run in (none on macOS, which has no `flock`), and
  one core left free. On a host that also serves something, suites started together slow each other
  and it.
- **Only what a change affects:** `mise run test-backend-changed` (pytest-testmon, which records
  what functions each test runs; it does not see migrations, SQL, fixture files, modules of
  declarations such as the models, or what a session fixture runs, `create_application` above all)
  and `mise run test-web-changed` (Vitest's import graph) are for the inner loop; the review and CI
  run everything.
- **Under load:** a CI agent runs several pipelines at once, so no test measures wall time. A speed
  check measures CPU time (`time.process_time()`), with room for a slower agent. A test waits for
  what it expects (an event, a callback, `findBy*` / `waitFor`), never a fixed sleep, before
  asserting that something happened; to show that nothing did, it moves a fake clock past the delay
  (`pass` in `web/src/test/compose.ts`). The web tests' waits share one limit, `asyncUtilTimeout` in
  `src/test/setup.ts` (10 s), and `testTimeout` (60 s) only guards against a hang; neither is set
  per test. A file whose screens load code lazily loads it as it starts (the Settings
  categories: `await loadSettingsCode()`), so its first compile is not inside a test's wait.
- **Editions:** the shared test apps pass `features=ALL_FEATURES`, so a developer's
  `MAILROOM_FEATURES` does not change the suite; `tests/test_editions.py` builds the others.
- **OIDC** tests run against `mailroom.dev.fake_idp` (also `mise run dev-idp`) through
  `httpx.MockTransport`, so they never reach the network.
- No end-to-end browser test framework; browser checks by agents use chrome-devtools-mcp
  (`AGENTS.md` — *Manual / browser-based testing*), not CI.

## Accessibility

WCAG 2.2 AA is the aim; what is enforced:

- **Keyboard:** every control is reached and worked by the keyboard, with the patterns ARIA gives
  its role (menus, tabs, the tree, the splitter); a dialog or the drawer takes focus and gives it
  back. `eslint-plugin-jsx-a11y` runs in `check-web`.
- **Page titles:** each page names itself in the tab's title, the app after it (*Inbox · work ·
  Mailroom*), through `usePageTitle` (`web/src/lib/page-title.ts`); the deploy banner's label goes
  before it.
- **Single-key shortcuts** (WCAG 2.1.4): the shortcuts of one character alone (Mail's, and `/` in
  Filters) are turned off in *Settings*, *Appearance* (`single_key_shortcuts`, on by default), as
  speech input types them; then no button, menu or palette entry names one either
  (`web/src/lib/single-keys.ts`). Escape and Ctrl+K / ⌘+K stay.
- **Dragging** (WCAG 2.5.7): whatever a drag does, a press does too: a message moves from its menu,
  the list is sized from the command palette.
- **Skip to content:** the first control of every signed-in page, shown with focus: to the page's
  `main`, or on Mail to the first message of the list.
- **Focus:** whatever the keyboard focuses shows a ring in the `ring` token (`:focus-visible` in
  `web/src/index.css`, or the element's own `focus-visible:ring`); nothing hides it without one. When what has it goes
  away (a recipient removed, a message moved), the control next to it takes it, unless the page gives
  it a better place: `useKeptFocus` (`web/src/lib/keep-focus.ts`), for the keyboard and screen
  readers only. A control pressed again and again to its end (the Up and Down of an order) is
  `aria-disabled` there rather than `disabled`. Focus scrolled to stops clear of the bars that stick
  to the page's top and bottom (`scroll-padding` in `web/src/index.css`).
- **Contrast:** text pairs 4.5:1 and the ring, a field's border (`input`, where `border`
  is for lines that only decorate), the star mark, the unread dot and other non-text
  marks 3:1 against what they sit on (a list row's highlight too), every theme and accent, in
  `web/src/theme/contrast.node.test.ts`.
- **axe in `test-web`:** `expectNoAxeViolations` (`web/src/test/axe.ts`, axe-core) runs on the app
  shell (signed out, signed in, its menu), Mail (the list, a text and an HTML message, the phone
  layout with its drawer, the composer with its toolbar and an attachment), Home, the Settings
  (General, Security, Accounts with the add form, an account), Filters, a rule set, the filter editor, Activity and Users. Any
  finding fails the test. Contrast is left to the test above, since jsdom
  loads no stylesheet.
- **Reduced motion:** with `prefers-reduced-motion`, transitions and animations stop (the drawer,
  a phone's sheets and swipe, smooth scrolling in the Settings).
- **Touch targets:** a phone's menu entries are 44 px high at least (a sheet's, `min-h-11` in `web/src/components/ui/menu.tsx`);
  on a touch screen (`pointer-coarse:`) the selection toolbar's buttons, *Refresh*, a row's buttons and its actions
  once swiped into view, *Select*, select mode's ✕ and its whole rows (a tap anywhere on one
  toggles it), *Select all*, a picker's entries and a filter row's switch (its touch area), Up,
  Down, Edit and Remove (icons alone below `sm`), a rule set's Remove on `/filters` and the user
  menu's avatar (its hit area) are 44 px too, the desktop's density unchanged; a sidebar folder's
  and a saved view's More button show on a touch screen, not only on hover.
- **Sheets and history:** a phone's sheet adds a history entry so that Back closes it
  (`web/src/components/ui/back-closes.ts`): pushed through the router's history at the same address,
  with the sheet depth beside the router's state, and gone back over through it, both with
  `ignoreBlocker` (neither leaves the page); the router loads the same matches again on each. A raw
  `pushState`, which TanStack wraps, would reach the router as a push it did not make and the Back
  over it as a `GO 0`, which a navigation blocker undoes with `go(0)`, a reload. Each close goes back
  once however often it is asked, and its choice runs once, when the Back lands. A page pushed over
  an open sheet (a notification's click) or replacing its entry closes it without going back, and
  going back onto the entry it left, which no sheet holds, goes back over it too, so no Back is
  spent on it.

## Internationalisation

English is the source language; Italian is kept in parity (`mise run check-web` runs `i18n:check`).
Locales live in `web/src/locales/<lng>/<namespace>.json`. Shared strings are in `common`; a feature
whose screens load lazily keeps its own namespace (`filters`, `mail`, `activity`), added when they load and falling
back to `common`, so its strings stay out of the first load.

## CI/CD and releases

[`ci-cd.md`](ci-cd.md).
