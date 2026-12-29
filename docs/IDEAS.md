# Ideas

Exploratory, not scoped, not scheduled, no maturity. Promote to [`TODO.md`](TODO.md) or
[`REQUIREMENTS.md`](REQUIREMENTS.md) when agreed; delete when dropped.

- **Explain a suggestion in plain words** next to the generated rule ("every mail from these three
  senders went to Receipts").
- **Suggestion quality metrics** — how often accepted suggestions are later edited or disabled.
- **Filters over several messages at once**, rather than each message alone: duplicates first.
  Within one folder is the easy case (the same `Message-ID`, or the same sender, date and
  body); across folders, and across accounts (the same mail received by several mailboxes), is
  the hard one. Mailroom's filters look at one message at a time today.
- **Provider sign-in beyond Google and Microsoft** (raised 2026-12-03 with milestone H):
  - **Generic OAuth2 for self-hosted mail** — a server such as Dovecot or Stalwart that accepts
    `OAUTHBEARER` (RFC 7628) tokens from the instance's own OIDC provider (Authentik, Keycloak):
    the operator configures the issuer and scopes, and accounts there sign in through it.
  - **Yahoo and AOL** — their OAuth2 for IMAP needs Yahoo's approval as a commercial application;
    worth asking only if many users have such accounts.
  - **Device flow** (RFC 8628) — for the command-line tools, where no browser can return to
    Mailroom; Microsoft offers it for IMAP, Google not for mail.
- **More with calendar invitations** — today one is shown and answered by mail, and nothing is
  kept. A calendar could follow: the events accepted in one place, an invitation that clashes
  with another pointed out, an event added to an outside calendar (CalDAV), and invitations
  written in the composer.
- **Explore enhancements of the rich text editor** (raised 2026-12-29) — see what the
  [composer's editor](requirements/mail-client.md#web-editor) lacks and what is worth adding. For
  example, table editing: inserting a table, adding and removing rows and columns. Known gaps: the
  colours of a table's cells are dropped, and the signature editor flattens a pasted table to text.
- **Show the drafts that answer a message** (raised 2026-12-29) — opening an email shows the drafts
  already begun in answer to it, to pick one up from there rather than look for it in Drafts. Today
  only a Gmail [conversation](requirements/mail-client.md#conversations) opened from a row of
  several messages lists its drafts, as any other message, not marked as drafts; a message listed
  alone opens without them. Other accounts' conversations are read from the message's folder and
  Sent, never Drafts.
- **Invite links** (left out of milestone J on 2026-12-11) — a one-time link an admin sends, with
  which a person picks their own username and password. Sign-up through the identity provider covers
  those who have a sign-in there.
- **Moved from the to-do list** (2026-12-26):
  - **Command-line client** for a running instance, signing in with a personal API token.
  - **`run`, filters from the command line** with no server, over mailroom-core; it settles whether
    core keeps the database ([`CONTEXT.md`](CONTEXT.md) — *Where the family is heading*).
  - **Mail templates with variants per recipient** (to specify): logic-free `{{ placeholders }}`,
    each value HTML-escaped, from the recipient (a contact) or typed per recipient (a table, a
    CSV); a missing value holds back that recipient only. Rendered once on the server, so the
    preview cannot drift from what is sent; sent one by one by the worker, each recipient pending,
    sending (recorded before the server is called), then sent or failed, so none gets it twice. A
    real sandboxed engine with autoescape only if conditions are ever needed.
  - **Contacts over CardDAV** — the user's address book for autocomplete and sender names.
  - **More themes** — alternative palettes to choose beside Soft (Sand, Lilac, Moss and Ink were
    proposed).
  - **Default email app on Android** — a Trusted Web Activity wrapper with a `mailto:` intent
    filter, as no Android browser lets a web app take those links; only if wanted. iPhone cannot:
    only a native App Store app may be the default mail app.
