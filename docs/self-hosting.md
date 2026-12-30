# Run Mailroom yourself

From nothing to a working instance on one machine, with the images each release publishes and a
PostgreSQL of its own. Everything beyond that (Podman Quadlet units, single sign-on, sign-in with
Google or Microsoft, what a proxy must allow in detail) is in [`deploy.md`](deploy.md).

## What you need

- A Linux machine (64-bit x86 or ARM) that is always on, with Docker and its Compose plugin.
  Podman with `podman-compose` works too: read `podman compose` for `docker compose` below.
- A domain name that points to it, and a reverse proxy that serves it over HTTPS. Browsers keep you
  signed in over HTTPS only.
- A mailbox somewhere, over IMAP and SMTP. Mailroom is a mail client, not a mail server: it keeps an
  index of recent mail, while the mail itself stays where it is.

The machine must reach your mail servers (usually ports 993 and 465 or 587) and, for push
notifications, the browser vendors over HTTPS.

## 1. Set it up

Take the two files of [`deploy/compose/`](../deploy/compose/) at the release you want, from the
[releases page](https://github.com/sgorblex/mailroom/releases) (images are published from the
release after 0.25.0 on):

```bash
version=<version>   # without the v
mkdir mailroom && cd mailroom
base=https://raw.githubusercontent.com/sgorblex/mailroom/v$version/deploy/compose
curl -fsSLO $base/compose.yml
curl -fsSL $base/.env.example -o .env
chmod 600 .env
```

Fill in `.env`: the version, a password for the database and a secrets key (`openssl rand -hex 32`
gives one of either), and the address you will open.

**Keep a copy of `MAILROOM_SECRETS_KEY` somewhere safe, apart from the backups.** Mailbox passwords
are encrypted with it. If it is lost or changed, everyone has to enter theirs again.

## 2. Start it

```bash
docker compose up -d
docker compose ps       # api turns healthy once it has set up the database
```

## 3. Create the first user

```bash
docker compose exec api .venv/bin/python -m mailroom.dev.create_user <name> --admin
```

It asks for a password. This user is an admin and adds the others in *Admin › Users*.

## 4. Put it behind your proxy

Mailroom listens on `127.0.0.1:8080` only, without TLS. With [Caddy](https://caddyserver.com), which
gets the certificate by itself, this is the whole configuration:

```
mail.example.com {
	reverse_proxy 127.0.0.1:8080
}
```

With nginx, inside the `server` block that has your certificate:

```nginx
client_max_body_size 40m;             # attachments

location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $host;      # assistants are refused under any other name
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;  # sign-in limits count by client
    proxy_read_timeout 130s;          # an assistant's send can take that long
}
access_log off;                       # addresses can hold searches and folder names
```

Don't publish port 8080 itself: the last address in `X-Forwarded-For` is trusted.

Open the address, sign in, and add your mailbox in *Settings › Accounts*. Many providers, Google
among them, want an *app password* there rather than your own.

### A mail server of your own network

Mailroom refuses to connect to a mail server at an internal address, since any user could otherwise
point it at whatever runs in your network. If yours is on a LAN, a VPN, the same machine or a
container network, list in `.env` the server names your accounts use, exactly as entered there:

```bash
MAILROOM_ALLOWED_INTERNAL_MAIL_HOSTS=mail.example.lan
```

Then run `docker compose up -d --force-recreate`: the setting is read at start, and
`podman-compose` does not notice a changed `.env` by itself. Several are separated by commas or
spaces, and an IP address or a network (`192.168.1.0/24`) works too. Users can reach every port of
what you list, so list no more than the mail server. A name that resolves to a public address needs
nothing.

- **On the same machine:** `localhost` and `127.0.0.1` are the container itself, not the machine. Use
  a name or address of the machine that containers can reach, such as its LAN one (with rootless
  Podman, `host.containers.internal`), and list that.
- **In a container:** put `web` (whose network the API shares) and `worker` on the mail server's
  network, use its name there as the server, and list that name. In a `compose.override.yml` beside
  `compose.yml`, for a network called `mail`:

  ```yaml
  services:
    web:
      networks: [default, mail]
    worker:
      networks: [default, mail]
  networks:
    default: {}
    mail:
      external: true
  ```

Either way its certificate must be valid for the name the account uses.

To connect an assistant, *Settings › Apps and data* shows the address to give it.

## Updating

Read what changed in the [changelog](../CHANGELOG.md), make a backup (below), then set the new
`MAILROOM_VERSION` in `.env`:

```bash
docker compose pull
docker compose up -d
```

The API updates the database when it starts. **An older version does not run on an updated
database**: to go back, restore the backup made just before, with the old version in `.env`.

Compare your `compose.yml` with the new release's now and then. Don't change PostgreSQL's major
version (the `18` in it) by hand: the new one cannot read the old one's files. Make a backup, then
restore it into an empty volume of the new version.

## Backing up

Two things: the database, and `.env` with its secrets key. One is of little use without the other,
but whoever has both can read your mailbox passwords, so don't keep them in the same place.

```bash
docker compose exec -T postgres pg_dump -U mailroom -Fc mailroom > mailroom-$(date +%F).dump
```

It can run while Mailroom is in use.

## Restoring

With `compose.yml` and the `.env` of the backup's time in place (the same `MAILROOM_SECRETS_KEY`, and
the same version or a later one), on this machine or a new one:

```bash
docker compose stop web api worker
docker compose up -d postgres
until docker compose exec -T postgres pg_isready -h 127.0.0.1 -U mailroom; do sleep 1; done
docker compose exec -T postgres dropdb -U mailroom --force --if-exists mailroom
docker compose exec -T postgres createdb -U mailroom mailroom
docker compose exec -T postgres pg_restore -U mailroom -d mailroom --exit-on-error < mailroom-<date>.dump
docker compose up -d
```

This replaces what is in the database now.

## When something is wrong

- **It does not start:** `docker compose logs api worker`. One JSON object per line; `level` and
  `message` say most of it.
- **Signing in does nothing:** the page is open over plain HTTP. Use the HTTPS address.
- **An assistant cannot connect:** `MAILROOM_PUBLIC_URL` must be exactly the address you open, and
  the proxy must pass `Host` on unchanged.
- **"at an internal address, which is not allowed here":** list the mail server (*A mail server of
  your own network*, above). `docker compose logs api worker` names the address it has.
- **New mail does not appear, filters do not run:** the worker is not running. One is needed, and
  only one.
- **Password forgotten:** an admin sets a new one in *Admin › Users*.
