# Offline

Mailroom on a phone without a connection: the installed app opens, shows the mail kept on the
device, and catches up once the connection is back. It stays the installed web app (PWA); a
native wrapper comes in only where a PWA cannot do something (the Android default mail app,
[`../IDEAS.md`](../IDEAS.md)'s *Default email app on Android*).

**Maturity: Current** — built in two steps, agreed with the owner on 2026-12-15: step 1, *Opens
offline* and *Offline reading*, then step 2, *Offline actions*, the *Outbox* and *Search on the
device*.

## Opens offline

The [service worker](mail-client.md#service-worker) keeps the app itself, so the installed app
opens without a connection, on every browser that runs it, whether or not *Offline mail* is on.

- **What it keeps**: every file of the build (`index.html`, the hashed scripts and styles, the
  locales, icons and fonts), listed at build time into the worker, which therefore changes with
  every build that changes a file. Installed once the worker installs; a file that fails to load
  fails the install, and the worker that was running stays. A first worker installs anyway,
  keeping nothing, so that its notifications work.
- **Pages**: a navigation to a page of the app's (not `/api/`, `/mcp`, `/oauth/`,
  `/.well-known/`) is answered the kept `index.html` at once, so the app opens without waiting on
  the network and finds out afterwards whether the server answers; before the files are kept, the
  network answers. A new build comes as a new worker (below), so a kept page is never stale for
  long. Hashed files are answered from what is kept, else the
  network. Nothing else passes through the worker but what *Offline reading* answers.
- **A new version**: the new worker waits while a page of the app's is open; the page shows *A new
  version of Mailroom is ready* with *Reload*, which lets the new worker take over and loads
  every open page again (the page pressed on at least, should the old files be gone already). The
  *Reload* beside *This page is an older build than the server's* (staging's banner, the foot of
  the settings) first asks for the new version and installs it, then does the same: loading the
  page alone would open the kept one again. The previous version's files stay kept until the new worker takes over, so
  a page still open on it can load the parts it has not loaded yet.
- **Offline banner**: while the browser says it is offline, or Mailroom cannot be reached (no
  answer, or the proxy's `502` while the API is down), a line
  above the mail screen says *Offline*, with the time of the last sync when *Offline mail* is on.
  It goes once the server answers again. A page that opens on what was kept (*Reading offline*)
  shows it only once the server is found unreachable, not while it is asked. Where the device
  says it has no connection, a change (any request but a read) is not sent: it is refused at once,
  worded *This needs a connection*, until *Offline actions* queue them (a server that did not
  answer still gets the next one, so that a retry of a lost change reaches it).
- **Development**: the dev server's worker keeps nothing and answers nothing, so Vite's reloads are
  untouched.

## Offline reading

*Offline mail*, in *Settings › Reading*, keeps mail on the device for reading without a
connection. Off until turned on, **per device** (the browser's storage), never by the server.

### What is kept

- **Folders**: INBOX of each of the user's accounts, plus the folders the user picks on this
  device. The [views](mail-client.md#views) that read those folders (*All inboxes* first) and the
  [conversations](mail-client.md#conversations) of their messages come with them, as the app reads
  them online.
- **How far back**: 30 days, by the messages' dates.
- **Each message**: its row, its read as the message view opens it (headers, text, tags, flags, the
  invitation card), its whole text (up to 500,000 characters) where that read leaves some out (past
  its first window, quoted history, a signature), for the search alone, its HTML document
  (`remote=0`: remote images are never kept; `cid:` images come inlined, as the server serves them)
  in the theme the device shows, its conversation, and each attachment of up to **1 MB**. Bigger attachments, the `.eml` source and the printable page need
  the connection.
- **What the screen needs around it**: the user (`/auth/me`, with their settings), accounts and
  their keywords, folder lists, views, quick views, tags and sender views. Nothing else: no
  session, token, grant, send, audit or other setting the server keeps private.
- **At most about 200 MB**: past it, the lists no sync asked for in 30 days go first, then the
  oldest messages, then the other reads, oldest first. The browser is asked to
  keep the data (`navigator.storage.persist()`); the setting says how much the browser holds,
  when it last synced, and whether the browser may clear it.

### Sync

The open app syncs when one is due: when *Offline mail* is turned on, when the last sync ended 15
minutes ago or more, or when the folders or the list choices changed since; it looks once the server
first answers the app as it opens, when the connection comes back, and every minute while open. So an
app opened again within 15 minutes of a sync opens without one. *Sync now* syncs at once. One page of
the app's syncs at a time, and over again when the folders or the list choices change. Each sync reads each kept list's pages
newest first down to 30 days back (at most 40 pages a list), then each message not kept yet (at
most 10 of a conversation), one request at a time so the server's own work is not crowded out. A
message already kept is not read again, but for its whole text where that was not kept with it
(opened online, or kept before the whole text was): its row's flags and tags come from the fresh list,
while its view keeps those of when it was kept, and the
[read receipts](mail-client.md#read-receipts) known then. A message the server refuses to read (gone since the
list) is skipped for the next sync. A list the server refuses is passed over too, and an account
whose folders it refuses (a login it cannot make) is named under *Kept on this device*; the rest
syncs, and that sync drops nothing, so the mail kept before stays. Otherwise messages that left the
kept lists, or grew older than 30 days, are dropped, those the user opened elsewhere too. A sync cut off (offline again, the app closed)
takes up where it stopped. Nothing syncs with the app closed:
a browser's background sync is not relied on (WebKit has none).

### Reading offline

While *Offline mail* is on, every read of the app's goes to the server as before, and the worker
keeps what the server answers to the reads listed above (never a refusal, a partial answer or what
is past its size): what the sync reads, and what the user opens of them online, until the next sync
drops what is not in the kept lists. Searches are posted, so never kept. When a read fails because
the network does, the proxy answers `502` for an API that is down, the device says it is offline,
or no answer comes within 5 seconds (the network's answer is kept still when it comes, and the
reads after it wait no more until the network answers one), the worker
answers it from what is kept, marked `X-Mailroom-Offline: 1` (a list
kept only by conversation, or only not, answers either way). Until the server first answers a
page, its reads ask for what is kept first (`X-Mailroom-Kept-First: 1`), so the app opens on the
kept mail without waiting on the network: the worker answers what is kept at once, marked
`X-Mailroom-Kept: 1`, asks the network behind it and keeps its answer, and tells the open pages
whether the server answered (within the same 5 seconds); once it has, the page reads again what it
showed of the kept mail, and the sync starts. A read that nothing kept answers (a
folder not kept, a page past 30 days, a search) is refused `503` `not_kept`, worded *Not kept on
this device: it needs the connection*. The worker alone writes what
is kept, with an index of it by message, from which the oldest messages go once past about 200 MB.

- **The HTML view offline**: a sandboxed frame without `allow-same-origin` is not one the worker
  controls (its document and images would not load), so offline the message view frames the kept
  document through `srcdoc`, with the server's CSP as a `<meta>` and the same sandbox. Its height
  and image scripts run there by their hashes, which the SPA's own CSP admits for this (`script-src
  'self' 'sha256-…' 'sha256-…'`, nginx's `Content-Security-Policy`).
- **Remote images** are named as not kept on this device, and shown by none of its buttons.
- **Signed in**: offline, the kept `/auth/me` keeps the user signed in on this device; online, the
  server's answer counts.

### Wiped

Everything kept is deleted from the device on sign-out, when the server ends the session (a `401`),
when another user signs in on the device, when *Offline mail* is turned off, and when 30 days have
passed since the server last answered this device as signed in (the worker tells the open pages
when it wipes for that).

The kept mail is protected by the phone's own storage encryption only. On iOS it should be the app
installed on the Home Screen: Safari may clear the storage of a site not installed and unused for
seven days, and the setting says so on an iPhone that is not.

## Offline actions

**Maturity: Current** — step 2.

Read and unread, flag, move, archive, junk, trash, Handled, snooze, mute and tag, done offline, show
at once on the kept mail and wait in a queue on the device, marked *Waiting to sync* on the row;
the queue is replayed in order once the server answers, through the same routes as online (so the
audit, the rule sets and the filter suggestions see them as the user's). An action on a message that
changed elsewhere meanwhile (moved, deleted) is dropped, never forced, and one the server refused
is not done: a notice on the open screen says how many of each. Actions that need the server at
once (*Unsubscribe*, *Every matching message*) are greyed out offline, *Move to…* lists no other
account's folders, and a *Report spam* done offline offers no filter. A notification button pressed offline joins the
same queue, which the worker then replays. Without background sync (WebKit), the queue is
replayed only while the app is open.

- **The queue**: the service worker's, kept with the mail (so wiped with it). While *Offline mail*
  is on it takes the mail actions' changes (`POST /api/v1/mail/messages/{flag,move,archive,junk,trash,tag}`
  and a message's `…/{ref}/snooze` and `…/{ref}/mute`): one goes to the server as it is while
  nothing waits and the device has a connection; else, the network failing or the proxy answering
  `502`, `503` or `504`, it is queued behind what waits and answered as done, marked `X-Mailroom-Queued: 1`: an
  organize route's one group per account and folder its refs name (no new refs, tags not read
  back), a snooze's and a mute's with no id of the server's (so they offer no Undo). One change
  decides at a time, so that none passes another still on its way. Where the device says it has
  no connection, the page sends only these to the worker, and refuses the rest at once (*Offline
  banner*).
- **Shown on the kept mail**: the worker lays the queue over the kept reads it answers: a list's
  rows a queued move or snooze takes (a conversation's once every message of it) are gone, a
  queued flag or tag is set; folder counts are not.
- **Replayed**: in order, once the server answers a read of the app's, or background sync says the
  connection is back; each action leaves the queue whatever the server answers of it, but one it
  does not answer (no network, `502` to `504`, signed out) stops the replay until the next try. The
  open pages are told how many went, and read their screens again, and which the server refused.
  An action the server did, whose answer was lost, is sent again: a move then comes back refused
  as gone, though it was done. Nothing is written back once the kept mail was wiped.
- **Notification buttons**: while *Offline mail* is on, a button pressed offline, or while actions
  wait, joins the queue as the pages' actions do, and no failure shows for it. What the server
  refuses of it on replay is told to the open pages alone: with none open, it goes unsaid.

## Outbox

**Maturity: Current** — step 2.

A message sent offline (from the composer or a `mailto:` link) waits in an *Outbox* on the device,
editable and deletable there. Once the server answers it is sent as the composer sends online: a
[held send](mail-client.md#send-later), with the same mark in the list and the account's Undo
window.

- **When**: with *Offline mail* on, Send in a composer while the page cannot reach Mailroom (the
  *Offline* line shows) puts the message in the Outbox and closes the composer, which says so
  beforehand. Not a draft built elsewhere and sent as it is, nor one a held send still holds:
  those need the connection, as Send later does. With *Offline mail* off, Send says the connection
  is needed.
- **Kept**: in the device's records of *Offline mail*, with its attachments and inline images,
  and wiped with them (*Wiped*): turning *Offline mail* off deletes what the Outbox holds. No save
  of the composer follows it, so no draft is left beside the message sent.
- **The list**: the sidebar's *Outbox* entry, shown while it holds anything, with how many
  messages wait. Each is listed with its subject, recipients, account and state (waiting for a
  connection, waiting to send, sending, or refused and why); *Edit* opens it in the composer,
  *Delete* deletes it after asking; neither while it is being sent. A reload of an open composer of one finds it there again. Once a composer of one
  saves to the server, its draft is the message: it leaves the Outbox for Drafts.
- **Sent**: by an open page of the app, as soon as the server answers it, oldest first, one at a
  time across the device's tabs; the one open in a composer waits. Each is saved as its draft
  (the version on the server the composer had saved, if any, replaced), then sent as Send sends,
  its toast offering Undo. Not reached (no network; `502` to `504`, `408` or `429`; signed out or
  refused as `403`), it waits, and is tried again after 30 seconds or when the connection comes
  back; so does a draft the server failed to save with an error of its own. Saved again elsewhere
  meanwhile, it is saved over the version Drafts holds now; gone from Drafts (sent or deleted
  there), it is not saved anew. A draft the server refuses to keep stays in the Outbox with the
  reason, for the user to change; a send that failed, or whose delivery is not confirmed (an error
  of the server's after a lost answer too), leaves the Outbox and the draft in Drafts, and a toast
  says so. Nothing goes back in the Outbox once *Offline mail* was turned off, or the user deleted
  the message while it was being sent.

## Search on the device

**Maturity: Current** — step 2.

Offline, the search box searches the kept mail on the device, bodies included (the server never
indexes bodies); online it searches as before. The syntax's fields that the kept mail carries
(`from:`, `to:`, `subject:`, `tag:`, the flags, dates) are honoured; others are said not to work
offline.

- **When**: the service worker takes every search of the app's while *Offline mail* is on, as it
  takes reads: the server's answer when it comes within 20 seconds (a slow search does not make
  the reads after it stop waiting on the network); else, offline or with the API down, the kept
  mail's, marked as answered offline. The next page of a search the device answered is the
  device's too; the next page of one the server answered needs the connection. Where the device
  says it has no connection, the page still asks the worker.
- **What it reads**: every row of the lists kept, each with its kept read's recipients (To, Cc)
  and whole text, quotes included, and the kept tags, views, quick views and folders; the actions
  done offline laid over the answer, as over a kept list.
- **How it matches**: as the server does, ignoring case: `from:` and `to:` within names and
  addresses, `subject:` within the subject, text within the subject, the sender, the recipients
  and the body; `after:` and `before:` by the day the message is dated, as its sender wrote it
  (the server's day can differ by one near midnight); the flags as the row
  holds them; `tag:` by the tag's name; the groups (`OR`, `-`, parentheses). Within the account and
  folder searched (INBOX unless named, `*` for all), their subfolders when asked, a view's folders
  (its own line is for its list, not for a search of it), a quick view's line (as kept, else as
  the page read it); newest first (or oldest, when asked), paged, each message alone in a page
  grouped by conversation.
- **Refused**: a Gmail search, a view or quick view the device did not keep, a built-in view whose
  folders it does not know (but All inboxes), a line that does not read or names a scope in a
  quick view's line, the next page of a search the server answered: refused before any mail is
  read, the search says it needs a connection, and what offline searches.
