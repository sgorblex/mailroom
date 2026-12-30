# Deploy

To set up an instance of your own from nothing, start with [`self-hosting.md`](self-hosting.md); this
page is the reference behind it.

**Runs in production since 0.2.0** (28 October 2026), on the operator's host, from the Quadlet units
below adapted to it. Staging runs the same images from Gitea's `staging` branch
([`requirements/ci-cd.md`](requirements/ci-cd.md) — *Staging*); its web container is given
`MAILROOM_DEPLOY_ENV=staging` too, as one `Environment=` line (not the API's environment file,
which holds secrets nginx has no use for), so it is installed as *Mailroom staging* with its own
icon. Production's web container needs nothing. A release tag builds and pushes both images, and the
host's config repository deploys them ([`requirements/ci-cd.md`](requirements/ci-cd.md) — *Release
and deploy*).

## Images

| Image | Built from | Runs |
| --- | --- | --- |
| `mailroom-api` | `backend/Containerfile` (context: repository root) | uvicorn on 8000, non-root, migrates at startup; `/healthz` for the healthcheck. Also the worker (`python -m mailroom.worker`, one instance: it runs the filters, watches folders over IMAP IDLE and syncs the mail index), which never migrates |
| `mailroom-web` | `web/Containerfile` (context: `web/`) | nginx on 8080, non-root, serves the SPA (`/connect` included), proxies `/api/`, `/mcp`, `/oauth/`, `/.well-known/oauth-` and `/.well-known/openid-configuration` to `127.0.0.1:8000`, sets the SPA's CSP |

**Never name an image `mailroom`**: in the production registry, `mailroom` holds the retired
standalone MCP server's images.

```bash
mise run build-containers            # localhost/mailroom-{api,web}:{<version>,latest}
mise run build-containers -- staging # :staging and :staging-<branch>-<sha>
```

`scripts/container-build.sh` picks Podman (or Docker; `MAILROOM_CONTAINER_ENGINE`), stamps OCI
labels (version from `version.txt`, git SHA and branch), and with `MAILROOM_REGISTRY` set also tags
and **pushes** `$MAILROOM_REGISTRY/mailroom-{api,web}` — a remote action, run only when asked;
releases do it from CI, with the buildx plugin rather than this script (`ci-cd.md`, *Release and deploy*). `build-containers` (`scripts/containers-both.sh`) pushes only once both
images have built, the moving tags last.

Releases are also published for others to run, at `ghcr.io/sgorblex/mailroom-{api,web}:<version>`
([`requirements/ci-cd.md`](requirements/ci-cd.md) — *Public images*).

## Runtime

Quadlet sketch: [`../deploy/quadlet/README.md`](../deploy/quadlet/README.md) — one pod (api, web,
worker), Postgres outside it, TLS on the host's reverse proxy, which must append the client to
`X-Forwarded-For` (login throttling keys on it, and sessions record it). The web container's nginx logs paths without
their query string, which can hold mail data (a folder name, a search the SPA keeps in its URL);
the host's proxy must log the same way, or not at all. The web container's own nginx (in the
image) allows a body of 30 MiB (`client_max_body_size 30m`) on `/api/v1/mail/drafts`, for a
draft's attachments and its HTML, 40 MiB (`40m`) on `/mcp`, for an agent's files as base64 and its
HTML, and nginx's 1 MiB default elsewhere. The host's proxy must allow the same on those two paths,
the only sizes it needs beyond its default, or it refuses them first. Its read timeout must also
cover the whole upload: at 60 s, 30 MiB needs about 4 Mbit/s, and a slower client gets the proxy's
502 or 504 partway through. On `/mcp` its timeout for an answer must be at least 130 s, as the image's
`proxy_read_timeout` is: a send tool may follow the delivery for 105 s before it answers.
The live updates stream (`/api/v1/mail/events`, server-sent events) stays open while a tab is:
the host's proxy must pass it unbuffered (it carries `X-Accel-Buffering: no`, which nginx
honours; Caddy flushes `text/event-stream` by itself) with a read timeout above its 25 s
heartbeat. The API container's uvicorn gives open requests 5 s at a stop, then ends them.
Push notifications go out over HTTPS (443) to the browser vendors' push services
(`fcm.googleapis.com`, `jmt17.google.com`, `android.googleapis.com`, `*.push.services.mozilla.com`, `*.push.apple.com`, `*.notify.windows.com`,
and any `MAILROOM_PUSH_SERVICE_HOSTS` adds): a host whose outgoing traffic is filtered must let the
API and worker containers reach them, or push stays silent. A changed `MAILROOM_SECRETS_KEY`
replaces the push key and drops every device: each browser where push was on subscribes again
when Mailroom is next opened there. Each push names the instance's contact,
`MAILROOM_PUSH_CONTACT` (a `mailto:` or `https:` URI), by default its https `MAILROOM_PUBLIC_URL`;
the worker reads the same environment file as the API, its `MAILROOM_SECRETS_KEY` included, which
must be the API's. The web image serves the service worker that shows them at `/sw.js` with
`Cache-Control: no-cache`, and `index.html` the same way: a host's proxy that caches must not keep
either longer, or browsers keep an old worker or an old page.

**A mail server at an internal address** (the same machine, a container network, a LAN or a VPN) is
refused unless `MAILROOM_ALLOWED_INTERNAL_MAIL_HOSTS` lists it, or any user could have Mailroom
connect inside the operator's network: host names (allowed whatever they resolve to), IP addresses
and networks (`192.168.1.0/24`), comma or space separated. What counts is the address the name
resolves to from inside the API and worker containers. An entry opens every port there to every
user's accounts, so name the mail server alone. **When upgrading** an instance from before this
setting, list such servers first: their accounts otherwise stop syncing and sending with "is at an
internal address", and the API's and the worker's logs name each refused host with its address
(`internal_host`). Both read the setting at start.

Operator environment, `MAILROOM_SECRETS_KEY` included:
[`../deploy/quadlet/mailroom-api.env.example`](../deploy/quadlet/mailroom-api.env.example).
`MAILROOM_FEATURES` chooses what the instance runs ([`REQUIREMENTS.md`](REQUIREMENTS.md) —
*Editions*); unset, everything. Only the mail client (its index's sync) and filters need the
worker: without both it exits 0 at start, so its unit may be left out, and it restarts only on
failure. A worker that loses its database (a
PostgreSQL restart) exits 1, so `Restart=on-failure` starts it again; only a stop it was asked for
(SIGTERM, SIGINT) exits 0. After adding `mail` or `filters`, start the worker
unit (`systemctl start mailroom-worker`), or install it if it was left out.

Logs go to the journal, JSON lines from INFO (`MAILROOM_LOG_LEVEL`). The job queue's own loggers
(`procrastinate.*`) log from WARNING: a job retried (a WARNING, though procrastinate itself logs
it at INFO) or failed for good (ERROR), not one line per job deferred, started and succeeded, which
were most of a worker's journal. To see every job while debugging the worker, set
`MAILROOM_PROCRASTINATE_LOG_LEVEL=INFO` in the env file and restart it.

## MCP server and OAuth

Specification: [`requirements/mcp.md`](requirements/mcp.md). Variables:
[`../deploy/quadlet/mailroom-api.env.example`](../deploy/quadlet/mailroom-api.env.example).

1. Set `MAILROOM_PUBLIC_URL` to the origin users reach (`https://mail.example.com`; a `:443` is
   dropped), with `mcp` in `MAILROOM_FEATURES` (the default when unset). Without it, or when it is
   not a plain origin with a valid host (the log says why), the MCP server and SSO are off.
2. The host's reverse proxy sends every path to the pod (the web container's nginx routes `/mcp`,
   `/oauth/`, `/.well-known/oauth-` and `/.well-known/openid-configuration` to the API) and keeps the request's `Host`, as Traefik does
   by default: `/mcp` answers only `MAILROOM_PUBLIC_URL`'s host (421 otherwise).
3. Check: `curl https://mail.example.com/.well-known/oauth-protected-resource/mcp` names the
   authorization server, and `curl -X POST https://mail.example.com/mcp` answers 401 with a
   `WWW-Authenticate` naming that metadata.
4. In claude.ai, add a custom connector named **Mailroom app** with the URL
   `https://mail.example.com/mcp`.

**Built-in mode** (`MAILROOM_MCP_AUTH=builtin`, the default) needs nothing else: claude.ai
registers itself (DCR, or its client ID metadata document), and the user signs in and approves the
client on Mailroom's `/connect` screen, with SSO there too when it is set up. Its `/oauth/register`
and `/oauth/authorize` throttles key on the client address from `X-Forwarded-For` too: a proxy that
does not append it puts every client behind one limit. **`oidc` mode** (`MAILROOM_MCP_AUTH=oidc`)
is the same server with sign-in through SSO only: it needs web SSO (below), and every connection
goes through the provider before the `/connect` screen, so the provider decides who may connect an
app.

### Authentik

One OAuth2/OpenID application serves both web SSO and, if wanted, external mode, so a user's
linked sign-in counts for both.

1. In Authentik, create an **OAuth2/OpenID provider** and an **application** for it (slug
   `mailroom`):
   - Client type **Confidential**.
   - **Signing key: an RS256 certificate. Mandatory**: without one Authentik signs with HS256,
     which Mailroom always refuses.
   - Redirect URIs (strict):
     - `https://mail.example.com/api/v1/auth/oidc/callback` (web SSO, `oidc` mode too)
     - `https://claude.ai/api/mcp/auth_callback` (external mode)
     - `https://claude.com/api/mcp/auth_callback` (external mode)
   - Scopes `openid`, `profile` and `email`.
2. Mailroom's environment, from the provider's page (the issuer is per application and ends in a
   slash):

   ```bash
   MAILROOM_OIDC_ISSUER=https://auth.example.com/application/o/mailroom/
   MAILROOM_OIDC_CLIENT_ID=<client id>
   MAILROOM_OIDC_CLIENT_SECRET=<client secret>
   MAILROOM_OIDC_NAME=Authentik
   ```

   Restart the API: the sign-in screen shows "Sign in with Authentik". Users must exist in
   Mailroom already, unless an admin turns on *Sign-up through the identity provider* in *Admin ›
   Instance settings* (then whoever the application's bindings in Authentik let in becomes a
   user); each links their sign-in in their *Settings* (or set
   `MAILROOM_OIDC_LINK_CLAIM=preferred_username`, [`requirements/mcp.md`](requirements/mcp.md) —
   *Web SSO*: only when Authentik's users cannot choose or change their usernames, since a first
   sign-in whose username equals a Mailroom username, exactly, becomes that user's). Once they have, an admin can turn
   passwords off (*Admin › Instance settings*: *External sign-in only*); should the provider break then,
   set `MAILROOM_PASSWORD_SIGN_IN=on` and restart the API to sign in with a password again.
   Disabling a user in Authentik ends nothing already open: their sessions, API tokens and connected
   apps go on. To end them, turn *External sign-in only* off, reset the user's password in *Admin › Users*
   with the option to revoke their tokens and apps ticked, and turn it on again; or remove the user
   ([`requirements/nonfunctional-requirements.md`](requirements/nonfunctional-requirements.md) —
   *External sign-in only*).
3. **`oidc` mode** (optional: MCP clients connect only through an Authentik sign-in):
   `MAILROOM_MCP_AUTH=oidc`, nothing else. Link each user's sign-in in their *Settings*
   first (or let `MAILROOM_OIDC_LINK_CLAIM` link it, as for web SSO): an Authentik user linked to
   nobody is refused. The provider decides who may *connect*: grants approved before, in either
   mode, keep working, and so do apps connected by a user Authentik no longer lets in. Revoke them
   in *Settings* to make those apps connect again through Authentik.
4. **External mode** (optional: Authentik issues the MCP tokens instead of Mailroom):

   ```bash
   MAILROOM_MCP_AUTH=external
   MAILROOM_MCP_OIDC_AUDIENCES=<client id>   # Authentik's aud is the client id
   # MAILROOM_MCP_OIDC_ISSUER defaults to MAILROOM_OIDC_ISSUER
   ```

   On the provider, for external mode:
   - **Scopes: add `authentik default OAuth Mapping: OpenID 'offline_access'`.** MCP clients ask for
     the scopes the protected-resource metadata advertises, `openid offline_access`; without the
     mapping Authentik issues no refresh token, and the user has to reconnect each time the access
     token expires. If `MAILROOM_MCP_OIDC_REQUIRED_SCOPE` is set, add a scope mapping with that
     scope name too.
   - **Advanced protocol settings → Access token validity** is how long one token lasts before
     the connector refreshes it. Keep it short (minutes): Mailroom checks these tokens itself, so
     revoking one in Authentik takes effect only when it expires (unlinking the user's sign-in in
     Mailroom stops it at once). **Refresh token validity** is how long a connector may go unused
     before its user has to reconnect.

   The built-in `/oauth/*` endpoints are then off. In the claude.ai connector's **advanced
   settings**, enter the same client ID and client secret (Authentik offers no dynamic
   registration). Only a user who has linked their Authentik sign-in in Mailroom gets in; anyone
   else's token is a 401. What is still to be checked about external mode is in
   [`requirements/mcp.md` — *Open questions*](requirements/mcp.md#open-questions).

## Sign-in through the provider

Mail accounts at Google and Microsoft can connect by signing in on the provider's page instead of
an app password ([`requirements/mail-client.md`](requirements/mail-client.md) — *Sign-in through
the provider*). Each needs this instance's own OAuth client there, `MAILROOM_PUBLIC_URL` set, and
the redirect URI `https://mail.example.com/api/v1/accounts/oauth/callback`. Without a client the
provider's accounts keep app passwords. Outgoing HTTPS from the API and the worker to
`oauth2.googleapis.com` and `login.microsoftonline.com` (the tokens are refreshed there).

### Google

1. In the [Google Cloud console](https://console.cloud.google.com), create a project, then open
   *Google Auth Platform*:
   - **Branding:** the app name, a support address and the authorized domain of
     `MAILROOM_PUBLIC_URL`.
   - **Audience:** *External*, then **Publish app** (*In production*). An app left in *Testing*
     signs its users out after 7 days. A Google Workspace domain whose users alone sign in may
     choose *Internal* instead: no verification, and no warning.
   - **Data access:** the scopes `openid`, `email` and `https://mail.google.com/`.
   - **Clients:** a **Web application** with the redirect URI above.
2. `MAILROOM_GOOGLE_CLIENT_ID` and `MAILROOM_GOOGLE_CLIENT_SECRET` from the client. The Gmail API
   need not be enabled: Mailroom stays on IMAP and SMTP.

`https://mail.google.com/` is a *restricted* scope. Unverified, the app works for at most 100
users in its lifetime, and each sees *Google hasn't verified this app* (*Advanced*, then *Go to
…*) on signing in: enough for a personal or family instance. Beyond that the app needs Google's
verification and, as Mailroom keeps the tokens on its server, a security assessment (CASA) by an
approved assessor every year, at the assessor's price.

### Microsoft

1. In [Microsoft Entra](https://entra.microsoft.com), *App registrations*, **New registration**:
   accounts in any organizational directory and personal Microsoft accounts, a **Web** redirect
   URI as above. A personal Microsoft account needs a directory first (a free Azure account).
2. **Certificates & secrets:** a new client secret. It expires (two years at most): renew it in
   time, or every Microsoft account must sign in again.
3. **API permissions:** delegated `IMAP.AccessAsUser.All`, `SMTP.Send`, `offline_access`, `openid`
   and `email`.
4. `MAILROOM_MICROSOFT_CLIENT_ID` (the *Application (client) ID*) and
   `MAILROOM_MICROSOFT_CLIENT_SECRET` (the secret's *Value*).

A personal Outlook.com mailbox must allow IMAP (*Settings › Mail › Forwarding and IMAP*); a
Microsoft 365 tenant must allow IMAP and SMTP AUTH for the mailbox.
