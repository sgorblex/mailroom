# Ideas

Exploratory, not scoped, not scheduled, no maturity. Promote to [`TODO.md`](TODO.md) or
[`REQUIREMENTS.md`](REQUIREMENTS.md) when agreed; delete when dropped.

- **Explain a suggestion in plain words** next to the generated rule ("every mail from these three
  senders went to Receipts").
- **Suggestion quality metrics** — how often accepted suggestions are later edited or disabled.
- **Tags** — coloured labels across folders and accounts, kept as IMAP keywords so other
  clients see them.
- **Read receipts** — asked before sending one, never automatic.
- **Remote images fetched on arrival** — through the image proxy as mail comes in, so the sender
  no longer learns when, or whether, a message was opened (the proxy alone hides only who).
- **Body search on the device** — an optional per-device cache of recent mail with its bodies, and
  a search over it, perhaps built with *Offline reading*. Decided on 2026-11-24: the server never
  indexes message bodies.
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
- **Invite links** (left out of milestone J on 2026-12-11) — a one-time link an admin sends, with
  which a person picks their own username and password. Sign-up through the identity provider covers
  those who have a sign-in there.
