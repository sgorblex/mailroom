# Operations

What an [admin](../GLOSSARY.md) sees and does about the instance. Agreed on 2026-12-11 (milestone J
in [`../TODO.md`](../TODO.md)).

## Admin area

**Maturity: Done**

*Admin* in the navigation, for admins only, at `/admin`, with a tab each for *Users*
(`/admin/users`), *Health* (`/admin/health`) and *Instance settings* (`/admin/settings`). It takes the place
of the *Users* page and of *Settings › Instance*, whose old addresses lead to their tabs. A user who
is no admin is told so. The *API status* page (`/health`) stays everyone's.

- **Users** lists each user's last visit, how they sign in (password, the provider) and how many mail
  accounts they have, and adds *Make admin* and *Remove admin*, never on oneself: there is always an
  admin. The rest is as before
  ([`nonfunctional-requirements.md`](nonfunctional-requirements.md) — *Sign-in*).
- **Instance settings** are [the whole instance's](../GLOSSARY.md), apart from a user's own.

## Health

**Maturity: Done**

`GET /api/v1/admin/health` (admins only; `mailroom.instance_health`) answers each part and
`problems`, the codes of what needs attention; the web words them. Read again by itself every 15
seconds while it is shown. Its first line says that all is well, or how many things
need attention.

| Part | Shows | Needs attention when |
| --- | --- | --- |
| Worker | running or stopped, and when it last finished a job | its heartbeat is over 30 s old |
| Queue | jobs waiting now and the oldest one's wait, jobs running, jobs failed in the last 24 hours, by kind | the oldest has waited over 10 minutes, or a job failed |
| Waiting for their time | held sends and snoozes, as counts | one is over 10 minutes late |
| Accounts | the failing ones only: user, account name, reason (one every folder fails with, a missing password or sign-in, or some folders failing), last good sync | any is listed |
| Database | its size, and the server's connections in use of those it allows | over 80 % are in use |

- **What an admin learns of another user's mail:** the account's name, the reason and the time.
  Never an address (an account without a name is shown as unnamed), a folder's name, a subject or a
  sender.
- **No alert:** the worker sends the notifications, so a stopped one could not announce itself. An
  outside monitor can watch `/healthz` and `/api/v1/ready`.

## Finished jobs

**Maturity: Done**

A job that ended is kept 7 days, for the Health tab and for looking into a failure, then deleted
with its events, in batches. One waiting or running is never deleted.

## Sign-up through the identity provider

**Maturity: Done**

An [instance setting](../GLOSSARY.md), off by default and offered only with an SSO provider: whoever
the provider lets into Mailroom becomes a user at their first web sign-in. Who that is, is decided at
the provider (in Authentik, by the application's bindings).

- The username is the provider's `preferred_username`, in lower case. One that is taken or that
  Mailroom does not allow is refused, and the person told to ask an admin: signing up never reaches
  an existing user. `MAILROOM_OIDC_LINK_CLAIM` goes first where it is set, as before.
- A new user is never an admin, whatever the provider says, and has no password until an admin sets
  one.
- Removing a user blocks the provider's sign-ins linked to them, or the next click would bring them
  back. The *Users* tab lists the blocked ones, and an admin lets them in again. One who never linked
  a sign-in leaves nothing to block: the admin shuts them out at the provider too.
- A user without a password cannot unlink the provider's last sign-in: it is their only way in.
- Only a web sign-in (`intent=login`) creates a user, never connecting an app (`intent=mcp`), nor a
  token of an external issuer. Signed out on the page connecting an app, the person signs in
  first, and may sign up there.

Invite links were left out: they would serve only people without a sign-in at the provider
([`../IDEAS.md`](../IDEAS.md)).
