# TODO

The next phases, roughly in order. Not a requirements document — see
[`REQUIREMENTS.md`](REQUIREMENTS.md) for scope and maturity, and [`IDEAS.md`](IDEAS.md) for
exploratory work. Once an item is done, remove it.

## Across the family

Mailroom is built on projects with their own repositories and checklists. As of 2026-11-12:

- **mailroom-mcp** (`../mailroom-mcp`, GitHub `sgorblex/mailroom-mcp`): retired on 2026-11-10 and
  archived; its Python port's core lives in `backend/core`.
- **imap-thingy** (`../imap-thingy`, GitHub `sgorblex/imap-thingy`): folded into mailroom-core
  as `mailroom_core.filters` on 2026-11-11; its last PyPI release, 0.8.1, points here, and its
  repository is archived.

## Family roadmap

In order. The reasons are in [`CONTEXT.md`](CONTEXT.md) — *Where the family is heading*.

- [x] **Fold mailroom-core into this repository** as a workspace package, with its history.
- [x] **Editions:** features chosen in config (mail client, MCP, filters) over an always-present
      base.
- [x] **Retire mailroom-mcp** (2026-11-10): the app's MCP covers its use, the audit trail
      included; its deployment is gone and its repository archived.
- [x] **Go public:** the whole history audited and rewritten where it named private things, and
      the repository public since 2026-11-10 (the earlier one stays private as
      `mailroom-archive`, with its pull requests).
- [ ] **One library under one app**, in this order:
  - [x] **Fold imap-thingy into mailroom-core** (2026-11-11): as `mailroom_core.filters`, with its
        history, its tests among core's and the app's imports moved over; the helpers only
        scripts used gone. Its last PyPI release, 0.8.1, says where it went; its repository is
        archived, and its Woodpecker repository and PyPI trusted publisher are gone.
  - [x] **Core's public API** (2026-11-11): ruff's `D1` rules on core's source, with the missing
        docstrings written; tests that the app imports only the subpackages' facades, that
        `mail` never imports `filters` and that core never imports the app.
  - [x] **One IMAP stack** (2026-11-12): the engine on core's connections, its searches, moves
        and flags core's, the client's move checks included; IDLE in `mailroom_core.mail`; the
        worker's watches and runs and the API's dry run on the app's mail pools, and
        `mailroom.accounts.mail` gone, so STARTTLS accounts filter too. Connections from plain
        config (`connections_from`), and `core/tests/filters/test_engine_mail.py` running
        filters with no app or database.
  - [x] **Engine parsing on core's MIME** (2026-11-13): the engine's criteria read the messages
        they fetch through `mailroom_core.mail.parsed_message` instead of mail-parser, which left
        the dependencies; an HTML-only body is matched as its visible text.
  - [x] **Tidy-ups** (2026-11-13): mailroom-mcp's leftovers out of core (`STANDALONE_USER`,
        its config.toml load path, the docs that named it as running); `mailroom.mail.service`
        and `mailroom.api.routes.mail` split by concern into packages, the OpenAPI unchanged.
- [ ] **Command-line tools:**
  - [ ] a client for a running instance, after personal API tokens;
  - [ ] `run`, for filters with no server, over mailroom-core; it settles whether core keeps the
        database ([`CONTEXT.md`](CONTEXT.md) — *Where the family is heading*).

## Client

- [ ] **Tier 1** (slice A, [`requirements/mail-client.md`](requirements/mail-client.md)):
  - [x] **Core mail read** — `render` and `mail` (with `mail.imap`) in mailroom-core 0.1.1, the
        app's pin.
  - [x] **REST** — folders, message list and search, message view, HTML document, part download.
  - [x] **Web** — `/mail`: folders with counts, list with load more, message view with the
        sandboxed HTML iframe and remote-content gate.
  - [x] **MCP** — the `mail_read` group.
- [x] **Tier 2 triage** (slice B, [`requirements/mail-client.md`](requirements/mail-client.md)) —
      move, archive, trash and flag over REST, the web triage (multi-select, toolbar, shortcuts,
      mark read on open) and the `mail_organize` MCP group.
- [x] **Tier 2 compose** (slice C, [`requirements/mail-client.md`](requirements/mail-client.md)) —
      compose, reply, reply all, forward, drafts and attachments through mailroom-core's send
      gate: compose, drafts and send in mailroom-core 0.1.3, the REST routes,
      the web composer and the `mail_draft` and `mail_send` MCP groups.
- [x] **Host proxy limit for drafts** — the production proxy sets no body limit, and its read
      timeout is now 300 s, so a 30 MB draft has time to arrive.

## Next: milestones and batches

In order. A batch is one stack, its items one branch each, in the order listed; a milestone is
released and checked in production before the next one starts. Batch 16 is the roadmap's:
*Suggestions*; the command-line tools follow the last one.

H became *Account sign-in* on 2026-12-03, as most accounts are Gmail's. The order after H,
agreed on 2026-12-11: I integrations, J operations, K suggestions, L mobile app.

### Milestone A: Urgent and accounts

#### 1. Urgent

- [x] **A folder with its subfolders** (urgent) — a folder's messages listed and searched together
      with all its subfolders' (an Inbox kept in subfolders, say), newest first: a toggle on the
      folder in the web, an option on `messages_list` and `messages_search` over MCP. Until the
      index, a bounded merge of the folders' own listings.
- [x] **Time zone per user** (urgent) — dates in the user's time zone, set on the profile (the
      browser's at first sign-in), in the web and over MCP.

#### 2. Accounts

- [x] **Account display names** — an editable name per account, one per account of a user,
      shown wherever the web names an account (a removed account shows as *Removed account*).
- [x] **Numbered account ids** — the id the filters, the audit trail, refs and MCP use is a
      number the instance gives, never shown in the web; accounts named by a slug before keep it
      as their name, unless another of the user's accounts already has that name.
- [x] **Account colours** — so the accounts stay apart in unified lists: a dot beside the
      account's name in the web.
- [x] **Account autoconfiguration** — on setup, look the address up in the provider's
      autoconfig, Thunderbird's ISPDB and DNS SRV records (RFC 6186); when nothing answers,
      offer presets (Gmail with an app password, iCloud, Fastmail, Yahoo).
- [x] **Mailbox quota** — each account's usage, from the server's IMAP `QUOTA`: a bar per
      account on the *Accounts* page.

### Milestone B: Acting on mail, reading it, filtering from it

#### 3. Actions

- [x] **Shared action registry and context menu** — one list of message actions behind the
      toolbar, the shortcuts and a right-click menu on messages and folders.
- [x] **Shortcut sheet** — `?` lists the keyboard shortcuts, read from the action registry.
- [x] **Undo** — a toast with Undo for a few seconds after a move, archive or trash.
- [x] **Drag and drop** — messages onto a folder, of the same account or another one.
- [x] **Select all matching** — after selecting all, act on every message the list or search
      matches, not only those loaded, with the count to confirm.
- [x] **Mark folder as read** — every message in a folder at once, with the count to confirm.
- [x] **Command palette** — Ctrl/⌘+K: go to an account, a folder or a settings page, and run the
      registry's actions on the open or selected messages; recents on an empty query.

#### 4. Reading a message

- [x] **Sender mismatch warning** — when a sender's display name is or looks like an address other
      than the one it sends from, show the real one and flag it.
- [x] **Sender authentication** — a badge for the SPF, DKIM and DMARC results, and a warning when
      they fail.
- [x] **Link safety** — a link's real address on hover, and a warning when its text names
      another site.
- [x] **"Sent to" address** — which of the user's addresses or aliases a message arrived at.
- [x] **Recipient summary** — "to you and 12 others", expanded on click.
- [x] **Mailing list badge** — the list's name, with its archive and unsubscribe at hand.
- [x] **Unsubscribe** — `List-Unsubscribe` one-click (RFC 8058) where the list supports it, else
      its link or address; never automatic, and with the offer of a filter instead.
- [x] **Replied indicator** — a mark on the rows the user answered or forwarded.
- [x] **Remote content per sender** — the remote-content gate remembers the senders the user
      trusts.
- [x] **Tracker count** — how many trackers the remote-content gate blocked, beside it.
- [x] **Print and download** — a message printed with its headers and sanitised body, remote
      images left out, or saved as its `.eml`.

#### 5. Filters from the client

- [x] **A filter from a message** — the filter editor pre-filled from a message (its list, its
      sender, the sender's domain unless a public provider's; never the subject).
- [x] **A filter from a search** — the current search turned into a filter's conditions.
- [x] **Report spam** — the message to Junk and, if the user wants, a filter that keeps
      sending its sender's mail to Junk.
- [x] **Mute a thread** — later replies arrive read
      ([`filters.md`](requirements/filters.md#muted-threads)).
- [x] **Match counts per filter** — how often each filter matched lately, so dead ones stand out.
- [x] **Rules for all accounts** — one rule set applied to every account of the user
      ([`filters.md`](requirements/filters.md)).
- [x] **Filters that move to another account** — the action, its checks and the loop-guard
      ledger, the filter editor's account and folder picker
      ([`filters.md`](requirements/filters.md#moves-to-another-account)), and the rule set's
      `disabled_reason` shown on the web where the app turned it off.

### Milestone C: The index

#### 6. Index and what it unlocks

- [x] **Index and live updates** — schema, initial sync, IDLE-driven refresh, push to the browser;
      lists and search move to the index.
- [x] **Unified folders and saved searches** (after *Index and live updates*) — a folder made of
      any folders of any of the user's accounts (*All inboxes* first), and a search kept as a
      folder; one mechanism for both: views (`/api/v1/mail/views`, the web sidebar).
- [x] **Unread only and quick filters** — one-click views of the list (unread, flagged, with
      attachments), which are preset searches: both, the same mechanism.
- [x] **Search syntax** — `from:`, `to:`, `has:attachment`, `is:unread`, `before:` and the like
      in the search box, with chips; MCP's `messages_search` takes it as `query`.
- [x] **Snippets** (after *Index and live updates*) — the opening of each message's text under its
      subject in the list, now stored with the index.
- [x] **Conversations in the list** — messages grouped by thread, not only on open: a row per
      conversation, read as a thread, acted on whole; the Profile turns it off.
- [x] **Large folders** — a virtualised list, so a folder of tens of thousands of messages stays
      smooth: its pages are read as it is scrolled.
- [x] **Desktop notifications** (after *Index and live updates*) — new mail, per folder.

### Milestone D: Writing and sending

First, fixes carried over from 0.14.0 testing:

- [x] **Gmail folder counts from the index** — a Gmail account's label folders are counted from
      All Mail's indexed rows and their labels in one query, instead of a STATUS per label (a
      folder list with 122 labels took over 20 s).
- [x] **Index dates in the user's time zone** — `after:`/`before:` on the index, and the age
      limit's first day, are days of the user's time zone, not UTC's.
- [x] **Index dates keep their offset** — an index row keeps its Date header's UTC offset, so a
      message's date reads the same from the index as live.
- [x] **Notification folders follow renames** — the desktop-notification folders follow a
      renamed folder (and its subfolders) and drop a deleted one.
- [x] **Views follow folders** — saved views' folders and a search's `in:` follow a renamed or
      deleted folder; removing an account deletes its saved searches; a search naming another
      user's account number is refused.
- [x] **Views behave as folders** — quick filters in a view; a search saved with its folder's
      subfolders keeps them; a view's folders held live while shown (10 at most); a search in a
      view reads only its unindexed folders live; the badge counts the accounts listed, a Gmail
      message once.
- [x] **Views of folders in the web** — *New view* and a view's *Edit…* pick its folders across
      accounts (100 at most); a view left with none says so, with its edit.
- [x] **Forward from the right address** — the web's forward starts from the identity the message
      arrived at, as a reply and MCP's forward do.

#### 7. Compose

- [x] **Reply from the right address** — a reply goes from the identity the message arrived at,
      another account's too when its mail is forwarded here.
- [x] **Signatures** — one per identity, added in compose.
- [x] **Quote the selection** — Reply with text selected quotes only that.
- [x] **Paste images inline** — a pasted image becomes an inline part of the message.
- [x] **Address autocomplete** — in compose, from the addresses the user wrote to.
- [x] **Rich text compose** — a TipTap editor sent as HTML with a plain text part, and a
      per-message switch to plain text.

#### 8. Scheduled by the worker

- [x] **Undo send** — a sent message is held for a few seconds, with Undo, before it goes to the
      mail server.
- [x] **Send later** — a time to send a message, run by the worker.
- [x] **Snooze** — a time to bring a message back, run by the worker.
- [x] **Vacation auto-reply** — on and off, with dates, once per sender, through the send gate.

#### 9. HTML and templated mail

- [ ] **HTML and templated mail** — two parts, sharing the send path:
  - [x] **Designed HTML mail:** a ready-built message (HTML, its plain-text part, inline `cid:`
    images, attachments) taken in as a draft, maybe later authored here from MJML. Previewed
    at phone and desktop widths, light and dark; checked before sending (images without
    `alt`, a `cid:` with no image or the reverse, over Gmail's 102 KB clip); a test send to
    the user; sent from the account, so it lands in Sent and its thread.
  - [ ] **Templates with variants per recipient** (a later milestone, to specify): logic-free
    `{{ placeholders }}`, each value HTML-escaped, from the recipient (a contact) or typed per
    recipient (a table, a CSV); a missing value holds back that recipient only. Rendered
    once on the server, so the preview cannot drift from what is sent; sent one by one by the
    worker, each recipient pending, sending (recorded before the server is called), then sent
    or failed, so none gets it twice. A real sandboxed engine with autoescape only if
    conditions are ever needed.

### Milestone E: Layout and look

#### 10. Design

- [x] **Theme and design pass** — palette, typography, light/dark switch: the Soft palette, the
      Figtree font, light, dark or as the device, six accents and three text sizes, on the Profile.
  - [ ] **Themes** (later) — alternative palettes to choose beside Soft (Sand, Lilac, Moss and Ink
        were proposed).
- [x] **App shell** — a new header with icon nav and a user menu, and a bottom tab bar on phones.
- [x] **Home page** — a real start page after sign-in instead of landing straight in a mail
      list, its content configurable (unread across accounts, flagged, recent filter runs, say):
      unread per inbox, what waits on the user, the filters' week and page tiles; the Profile's
      *Open on* goes to Mail, Filters, Accounts or Activity instead. The API status moved to
      `/health`.
- [x] **Every message action in the reading pane** — each action on one message (move, archive,
      junk, To sort, mute, filter like this, print, `.eml`, reply and the rest) offered in the
      pane beside the message, not only some of them there and the rest elsewhere: an action bar
      on the open message, on one row, the rest (and what does not fit) in its More menu; the
      list's toolbar is for selections.
- [x] **Layout and density** — the reading pane on the right, below the list or off; compact or
      comfortable rows.
  - [x] **Density** — comfortable, compact (less padding, no opening) or one-line rows, on the Profile.
  - [x] **Reading pane position** — right, below (a horizontal divider, its height per device) or
        off (the message over the list with Back, Escape or `u`), on the Profile; phones always
        open a message in full.
- [x] **A message list wide enough to read** — on a laptop the list column is too narrow to tell
      messages apart, and the checkbox, star and To sort icons take part of it. The columns
      resizable (widths kept per device), the folder pane collapsible or hidden until hovered, the
      row's icons shown on hover or selection only (or folded into one menu), and a compact mode
      putting sender, subject and date on one line.
  - [x] **Resizable list** — a divider between the list and the reading pane, by pointer or
        keyboard, its width kept per device and wider by default.
  - [x] **Folder rail** — the folder pane folds to a rail of icons (a button or `[`, on its own
        below `xl`), kept per device, and peeks over the list on hover or focus.
  - [x] **Calmer rows** — the checkbox on hover, focus or once selecting; the star and To sort
        toggles over the row on hover, small marks by the date when set. On a touch screen
        neither: a finger held on a row selects it.
  - [x] **One-line compact rows** — a third density, One line: sender, subject, as much of the
        opening as fits and date on one line where the list is wide enough, compact elsewhere.
- [x] **Undo where it is seen** — the Undo send toast is easy to miss where it is now: centred at
      the bottom of the window, larger, with the seconds left.
- [x] **Profile layout** — the Profile uses the width of a desktop screen, its sections side by
      side in a grid instead of one narrow column: grouped as Account, Appearance, Mail, Sending
      and Apps, with a nav on the left marking the group in view (`/profile#mail` links one), a
      sideways strip above them on a phone.
- [x] **Index folder picker** — the folders the index keeps chosen in a tree, one account at a
      time, with a filter box, a parent ticking its subfolders, and all/none, instead of one long
      flat list.
- [x] **Panes that scroll on their own** — the folder pane and the message list each scroll
      independently, as the reading pane does.
- [x] **Accounts apart from folders** — an account switcher at the top of the sidebar, the tree
      showing the chosen account's folders only, so changing account never means scrolling past
      another's folders; All inboxes and the views stay above it.
- [x] **Dark mode for HTML mail** — the sandboxed frame's colours adapted to a dark theme, off
      for a message with one click.
- [x] **HTML first** — a message with an HTML version opens in it, not in its text version (with
      *Dark mode for HTML mail*); the Text/HTML switch stays, and a switch away is remembered per
      sender.
- [x] **Mobile and installable** — a layout pass for phones, and a web app manifest (with
      *Theme and design pass*).
  - [x] **Installable** — a web app manifest and icons; offline came with milestone L.
  - [x] **Phone layout** — a Mail header (☰ folders drawer, search, compose), the list full
        width, a message in full view with its action bar at the foot.
  - [x] **Split view** — the list beside the message under the phone's header on foldables and
        tablets, turned on or off per device.
  - [x] **Default email app on desktop** — `mailto:` links open a new message: the manifest's
        `protocol_handlers` and a Settings button (*Email links* in
        [`mail-client.md`](requirements/mail-client.md#email-links)).
- [x] **Swipe actions** — on phones, archive and trash by swiping, the actions configurable.
- [x] **Accessibility pass** — screen readers, keyboard focus and contrast across the app, with
      automated checks in CI: axe on every main screen in `test-web`, a focus ring on everything
      the keyboard reaches, contrast checked for text and the ring in every theme and accent.

### Milestone F: Access, apps and data

#### Found while checking milestone E

Older than milestone E, seen in its browser check; fix before batch 11.

- [x] **Unread count drops by two** — opening an unread message lowers the folder's count twice:
      once by the client's guess when the mark-read answers, once by the live count the server
      sent for the same change. The guess should yield to a newer live count.
- [x] **Import, then Send refused** — an imported HTML draft whose `style` attribute is left
      empty by the cleaner is refused on Send ("That draft was not imported as built."): a second
      clean drops the empty attribute, so the two no longer match. The composer says only *Not
      saved*.
- [x] **Sent list after a send** — the copy is filed in Sent, but nothing syncs the index's Sent
      folder afterwards, so the app's Sent list misses it until the next sweep.
- [x] **Draft left after Undo, then Send** — after an Undo and a second Send the draft can stay in
      Drafts, though the message went once.
- [x] **Wide HTML on phones** — fit a newsletter laid out wider than the screen to its width,
      as phone mail apps do, instead of cutting it at the frame's edge.
- [x] **Speed, later** — what the milestone E speed pass left (its measurement found the rest):
  - [x] **Mail without waiting on mailbox logins** — `/accounts` logs in to every account's IMAP
        server for its keywords before the mail screen draws anything; answer first and fill the
        keywords in later, and start the list from the remembered account.
  - [x] **Fewer IMAP round trips per read** — skip selecting a folder that is already selected
        with the same UIDVALIDITY, and keep a message's BODYSTRUCTURE for a while (mailroom-core).
  - [x] **Mail code sooner** — load the mail screen's chunk without waiting for `/auth/me`, or
        ship it with the shell.
  - [x] **React Compiler** — the general form of the targeted memoising in the speed pass, so
        rows stop re-rendering when the open message changes.

#### 11. Profile, security and data

- [x] **Sessions** — the user's signed-in sessions on the profile, each one endable.
- [x] **Personal API tokens** — made and revoked on the profile, for scripts and the command-line
      client (*Command-line tools*), scoped with the same settings as a connected app's grant.
- [x] **Export** — the user's rule sets as JSON and their audit trail as CSV.
- [x] **Audit retention** — how long the audit trail is kept, a setting (90 days unless changed).

#### 12. MCP extras

- [x] **Attachments from agents** — `draft_*` and the send tools take new files as content
      (size-capped, type checked against the content) and rename attachments kept from
      messages. Lifts the rule that attachments are named by `ref` and `part` only, so its
      reasons are weighed first: what an agent may attach unasked, and tool calls that size.
- [x] **Per-app limits** — a connected app sees only the accounts the user chooses,
      and may send less than the account allows (drafts only, say).
- [x] **Activity per app** — the audit trail of one connected app or API token, linked from
      Connected apps and API tokens.

#### Added while building milestone F

- [x] **External sign-in only** — an admin's instance setting, offered when an OIDC provider is
      configured: sign-in through the provider alone, passwords refused and hidden, with an
      environment override in case the provider breaks.
- [x] **Handled mark** — *To sort* becomes *Handled* ("dealt with, the filters may sort it"), kept
      per account as the star, an IMAP keyword or a Gmail label; rule sets marked by Handled or by
      the star, and no rule set acting on different mail after the migration.
- [x] **Row actions chosen** — which actions a row shows on hover, and on touch by a swipe set to
      show them, an appearance setting (up to three, star and Handled by default).
- [x] **Search scope** — a search stays in the folder or view it was started from (from *All
      inboxes* it searches the remembered account's folder), shows its scope beside the box, and a
      *Search all mail* button widens it, with a way back.
- [x] **Fresh mail sooner**:
  - [x] **The index's turn in one job** — an account's due folders checked together, not one job
        each, with the syncs asked by IDLE, a viewed folder or new mail, and filter runs, ahead of
        the routine ones.
  - [x] **Index after a filter run** — the folders a run moved or flagged mail in synced right
        after it, another account's included.
  - [x] **Refresh button** — syncs the shown folder or view ahead of the queue.
  - [x] **All inboxes with subfolders** — an option, off by default, to take in INBOX's
        subfolders.

### Milestone G: Everyday use (0.18.0)

#### From using the app

To discuss before this milestone starts; none of it is decided.

- [x] **Unread rows stand out** — read and unread rows are not distinct enough in the message list:
      an unread row has a dot before its subject, bold text and the date in the accent; read rows
      are dimmed.
- [x] **Preload cold screens** — a screen never opened yet (Filters, say) has its code and data
      fetched in the background.
- [x] **Find a filter** — rule sets searchable by name, folder, trigger or content, links jumping
      to each account's, and a rule set's page listing the others on its folder.
- [x] **Read as text, per sender** — switching a message to text switches it alone and offers to
      remember it for the sender; HTML on a remembered sender's message offers to forget it.
- [x] **Defaults shown in settings** — each setting's default in its help text or as the empty
      field's placeholder.
- [x] **Folder lists folded in settings** — collapsible, so the settings need less scrolling; and
      the folders that notify, chosen across accounts, one account at a time.
- [x] **Settings by category** — per-account settings apart, after choosing an account, and
      unified where that makes sense; categories for the rest (`/settings/<category>`, the old
      Profile, Accounts and the instance settings moved in), each a panel of rows as the mockup.
- [x] **Settings searchable** — a search box over the settings, above their menu; each section in
      the command palette too.
- [x] **Header always in view** — the top bar stays visible on long pages such as the Profile; on a
      phone's Mail the Mail header takes its place.
- [x] **More in the command palette** — on every page; the folder's and the view's menus, views,
      select mode, quick filters, rule sets, the look and Sign out; greyed-out entries say why.
- [x] **Appearance from the mail view** — theme, density, text size and reading pane from the
      command palette.
- [x] **Select mode** — no row checkboxes until select mode starts (Select button, `*`,
      Ctrl+click, a long press); a selected row has a tint, an accent bar and a tick.
- [x] **Unified role views** — all Sent, Drafts, Archive, Junk and Trash across accounts, by role,
      so a new account joins them: built-in views, hidden until shown from the sidebar.
- [x] **Search help** — a guide to the search syntax beside the box, and completion of its terms.
- [x] **NOT and OR in search** — Gmail's operators: `OR`, `-` and parentheses, one grammar for
      the web, the API and MCP; the index, IMAP and Gmail search the same tree.
- [x] **Several folders and accounts in one search** — a *Search in* picker under *More options*,
      beyond today's one `in:` and one `account:` (or `*`): `sources` on the search, count, bulk
      and refresh routes. Saved as a view keeping both, its other terms searched in those folders.
- [x] **Default filter on lists** — a filter such as "hide handled" on lists and searches: per
      folder or saved view, off by default, a removable chip with the count it hides, kept by a
      search started there but never by *Search all mail*; a row that stops matching stays until
      the list is left or refreshed.

#### Found while checking milestone G

Part of this milestone (decided 2026-12-02):

- [x] **Select mode's actions on a phone** — the selection bar has a labelled *More* that opens
      the bottom-sheet menu (Move, Trash, Handled, Star…), not only toolbar icons.
- [x] **Swipe to trash** — its red background shows for a split second only.
- [x] **Move and trash at once** — the row leaves on the click, comes back on Undo, and comes back
      with an error if the server refuses; today it leaves once the server answers.
- [x] **One searchable folder picker** — moving a message picks its destination from a searchable
      list: full screen on a phone, a dropdown with a search box on a desktop. Settings that choose
      among many folders (indexed folders, folders that notify…) show a summary that opens the
      same picker, so the page never grows tall. Done so; the indexed folders open their tree (its
      own filter box, a parent ticking its subfolders) over the page rather than the flat picker.
- [x] **The filters' folder choice** — a rule set's folder and an action's target open the same
      searchable picker instead of a long dropdown.

After this milestone, to design first (to place in a later milestone):

- [x] **Quick views** — the default filter grows into quick views: saved sets of filters, sort and
      which row icons show (attachments…), switched with a button each; the default filter becomes
      the default quick view. Any quick view applies to any folder or view, and is offered
      everywhere unless limited to some.
- [x] **Rule sets on any folders** — one rule set over a choice of folders of any accounts (an
      INBOX of each, a subfolder…): INBOXes watched over IDLE, the others woken by automatic
      triggers.
- [x] **Older than any age** — minutes and hours as well as days; IMAP searches whole days, so the
      finer age is checked after the server's search.
- [x] **One spam filter** — *Filter for spam* adds the sender to one filter rather than one filter
      per address (today's merged into it once); its page removes single addresses.
- [x] **Handled as the server allows**:
  - [x] only the handled modes an account's server supports offered;
  - [x] a user setting ordering the modes, the first the server supports applied, each account
        following it unless it chooses its own.
- [x] **Sending address from any account** — the composer's From lists every account's identities,
      defaulting to the one the replied message was sent to, else the selected account's.
- [x] **Rename an attachment** — in the composer, without uploading it again.
- [x] **Several signatures per address** — by name, one the default, picked in the composer.
- [x] **Move and edit recipients** — an added address dragged between To, Cc and Bcc, or moved and
      edited from its own menu.
- [x] **Draft from the Drafts folder** — reported not opening in the composer on a desktop;
      opening a draft there should open the composer: check on staging, fix if it still fails.
      Gmail's drafts listed by their All Mail copy opened read-only; they open in the composer now.
- [x] **ChatGPT as an MCP client** — its connector's sign-in differs from Claude's and fails today.
      Its callbacks are allowed, its metadata document fetched, its `private_key_jwt` preference
      met with `none`.
- [x] **Views over MCP** — agents list *All inboxes*, views by role and saved views, as users often
      name no account. `views_list` and `view_messages` (list or search one).
- [x] **Quick actions on phone rows** — one or two icons at a row's end (Handled, Star…) for a
      single message without select mode, alongside swipe and long press.
- [x] **Order of the selection's actions** — the user orders the actions on selected messages, so
      the ones they use stay icons on the bar and the rest go to *More*.
- [x] **Leave select mode with the last tick** — unticking the only selected message leaves select
      mode.
- [x] **Own buttons on pushed mail** — the user chooses the buttons a new-mail notification
      shows (two at most, as Chrome shows): Archive, Mark read, Handled, Star or Trash.
- [x] **Room to read, and one scroll** — on a phone the message's headers, the list's buttons and
      the side margins took most of the screen, and a message scrolled in two places (the page
      and its HTML frame): short headers with Details, Select, Refresh and Import in the Mail
      header's menu, edge-to-edge rows and HTML, the list the screen's only scroll, and an HTML
      frame as tall as its message, so it scrolls with the page.
- [x] **Notifications that clear themselves** — a pushed message read, moved or marked Handled,
      anywhere, has its notification closed on every device.
- [x] **Preview in notifications** — a new-mail notification shows the start of the message
      under its subject, pushed or drawn by an open tab; none on a device that hides content.

- [x] **Drop the Home page** — its summary mostly repeated the mail screen; the app opens on *All
      inboxes*, or the page *Open on* names.

### Milestone H: Account sign-in

Sign-in through the provider instead of an app password
([`requirements/mail-client.md`](requirements/mail-client.md) — *Sign-in through the provider*).

#### 13. Sign in with Google and Microsoft

- [x] **OAuth2 accounts in core** — `AccountAuth` a union of `PasswordAuth` and `OAuth2Auth`
      (`XOAUTH2` for IMAP and SMTP), the access token from a callable the app passes.
- [x] **Provider clients and tokens** — the operator's Google and Microsoft client ids and
      secrets in the environment; the refresh token sealed like a password, access tokens
      refreshed in memory; *Sign in again* when the provider refuses, which stops sync, filters
      and sends with that reason and notifies.
- [x] **Sign in with Google** — the authorization-code flow with PKCE from the *Accounts* form
      when autoconfiguration names Gmail and the instance has a client; an app-password account
      switches to it and back. Operator docs: registering the app, publishing it unverified (the
      warning, 100 users) or verifying it (restricted scope, yearly CASA assessment), Workspace
      *Internal* apps.
- [x] **Sign in with Microsoft** — the same for Outlook.com and Microsoft 365, Microsoft no
      longer marked unsupported where the instance has a client. Built against Microsoft's
      documentation only: to check with a real account once the owner's Entra app exists.
- [x] **App password help** — for the providers that keep app passwords (iCloud, Yahoo, AOL,
      Fastmail, and Gmail without a client), a link to the provider's page that makes one.

### Milestone I: Integrations

#### 14. Integrations

- [x] **Calendar invites** — an `.ics` invite shown as a card, with Accept, Tentative and Decline.
- [x] **Filter import** — Sieve scripts and Thunderbird filters turned into rule sets.
- [ ] **Contacts over CardDAV** (later) — the user's address book for autocomplete and sender names.
- [x] **Remote image proxy** — shown remote images fetched through the server, so the sender
      never sees the user's address. Its security comes first: no request to private or loopback
      addresses (SSRF), images only, size and time limits, never an open proxy
      ([`requirements/mail-client.md`](requirements/mail-client.md) — *`GET /images/{token}`*).

### Milestone J: Operations

The design: [`requirements/operations.md`](requirements/operations.md).

#### 15. Operations

- [x] **Staging pipeline** — a staging instance on the same host, deployed from CI by pushing
      to the `staging` branch (*ci-cd.md*, *Staging*).
- [x] **Finished jobs deleted** — after 7 days; the worker kept every one it ever ran.
- [x] **Admin area** — *Users* and the instance settings in one place for admins, each user's last
      visit, ways to sign in and number of accounts, and making someone an admin.
- [x] **Instance health** — the worker, its queue, the failing accounts and the database, for the
      admins.
- [x] **Sign-up through the identity provider** — an instance setting, off by default: a user
      created at their first SSO sign-in.

### Milestone K: Suggestions

#### 16. Suggestions

Agreed on 2026-12-14 ([`requirements/filters.md`](requirements/filters.md#suggestions)): learning on
by default, agents' actions not learned unless the user allows it, a toast offer as well as the
Filters page, 3 actions on 2 days at 80%, and filter health in.

- [x] **Triage signals** — the user's own moves, trash, spam reports, stars and Handled noted with
      sender, domain and List-Id; undone ones; the settings switches and *Forget*.
- [x] **Suggestion engine** — the worker's grouping, thresholds, disagreements from the index,
      merging senders and adding to a filter; the API.
- [x] **Suggestions on the web** — the Filters page section, accepting through the filter editor,
      the toast offer and the palette entry.
- [x] **Suggestions over MCP** — `suggestions_list`, `suggestion_accept`, `suggestion_dismiss`.
- [x] **Filter health** — turn off unused filters, review ones whose moves are taken back.

### Before the offline app

Agreed on 2026-12-16, built before milestone L.

- [x] **Tags** — coloured labels across folders and accounts, kept as IMAP keywords or Gmail
      labels ([`requirements/tags.md`](requirements/tags.md)).

### Milestone L: Mobile app

Agreed on 2026-11-25: a PWA first, a native shell only if it falls short. Push came in G.
Scope agreed on 2026-12-15 and specified in [`requirements/offline.md`](requirements/offline.md):
step 1, opening and reading offline, then a check-in on the owner's phone; step 2, actions, the
Outbox and search.

#### 17. Mobile app

- [x] **Opens offline** — the app shell cached by the service worker.
- [x] **Offline reading** — opt-in per device, wiped on sign-out: 30 days of INBOX and chosen
      folders, no large attachments.
- [x] **Offline actions** — queued and sent when back online; tags and notification buttons too.
- [x] **Outbox** — mail sent offline waits on the device, then goes as a held send.
- [x] **Search on the device** — over the offline mail (*Body search on the device* in
      [`IDEAS.md`](IDEAS.md)).
- [ ] **App feel** — to list after a first look on the owner's phones.
- [ ] **Default email app on Android** — a Trusted Web Activity wrapper with a `mailto:` intent
      filter, as no Android browser lets a web app take those links; last, and only if wanted.
      iPhone cannot: only a native App Store app may be the default mail app.

## Folders and moves across accounts

In this order, after *One IMAP stack* (*Family roadmap*): each builds on the one before.

- [x] **Folder management** — create, rename (moving it in the hierarchy) and delete an account's
      folders, from the web and MCP. A rename updates the rule sets that name the folder. The
      first change that deletes permanently also brings the safeguards every later one keeps:
      the docs' "never deletes permanently" becomes "deletes only deliberately" (the rule was
      lifted on 2026-11-10), a confirmation on the web, a destructive-marked MCP tool, never a
      side effect, refusal tests and audit records.
- [x] **Move messages across accounts** (2026-11-14) — `mailroom_core.mail.move_to_account`:
      copied with flags and date, confirmed by `Message-ID` (Gmail's own search there), then
      the original to Trash or, when asked, deleted for good; never copied twice; a removal
      that fails leaves the message in both and says so; at most the user's `move_max_mb`.
      On the web the *Move to…* picker lists the other accounts' folders too; the `mail_transfer` MCP group (preview), recorded
      in both accounts.

## MCP and suggestions

- [ ] **MCP server** ([`requirements/mcp.md`](requirements/mcp.md)), in this order:
  - [x] **Filters service layer** — rule-set and filter logic out of the routes, so the API and the
        MCP share it.
  - [x] **Web SSO** — OIDC sign-in for existing users, linked sign-ins on the profile.
  - [x] **MCP endpoint and tools** — `/mcp`, the `filters_*` groups, the envelope, the audit line.
  - [x] **Built-in OAuth server** — DCR, CIMD, tokens, the `/connect` consent screen.
  - [x] **External issuer** — JWTs from Authentik or Keycloak, mapped through linked sign-ins.
  - [x] **Sign-in through SSO** (2026-11-13) — `MAILROOM_MCP_AUTH=oidc`: the built-in server,
        each connection signing in through web SSO before the consent screen.
  - [x] **Connected apps** — list and revoke grants on the profile.
  - [x] **Mail tool groups** — each with its client slice: `mail_read`, `mail_organize`,
        `mail_draft`, `mail_send` and `mail_folders` are on.
  - [x] **Consent per tool group** (2026-11-14) — the consent screen offers the served tool
        groups as checkboxes (those that send or delete for good unchecked), the grant records
        the choice, and a client sees and calls only those groups; a group served later waits
        for the user's approval under Connected apps, where an app's groups can be changed.
        Grants approved before count as approving the groups that were `stable`.
  - [x] **Signatures for agents** — agents list each identity's signatures and sign a message with
        one by name; `mail_signatures`, off until approved, creates and changes them.
  - [x] **Rich signatures** — one the editor cannot hold (a table, colours) stays as it is in the
        composer and in *Settings*; any can hold a small logo.
- [x] **Suggestions** — learn from the user's triage, propose filters with evidence (milestone K).

## Engineering and operations

- [x] **First deploy** — production since 0.2.0: database and role `mailroom` on the shared
      Postgres, backup line, Quadlet units, Traefik route.
- [x] **Release pipeline** — a release tag builds and pushes both images; the host's config
      repository deploys them.
