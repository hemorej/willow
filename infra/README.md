# infra — willow.jerome-arfouche.ca

Production runs on the shared DigitalOcean droplet described in
`~/Code/util/infra/` (OS, nginx globals, backups, restore). This directory is
everything specific to this app. Facts as of 2026-10-23.

## Where it lives

| | |
|---|---|
| Domain | `willow.jerome-arfouche.ca` (port 80 → https; `www.` redirects to the apex) |
| Stack | Express (`node server.js`) behind nginx; frontend built with `pnpm build`; PostgreSQL |
| Process | supervisor program `daemon-910985`, `user=forge`, **port 9090**, log `/home/forge/.forge/daemon-910985.log` |
| Site root | `/home/forge/willow/current/` → `releases/<id>/`, 4 releases kept; nginx proxies everything to `localhost:9090` |
| Database | local Postgres; role `bdi2user`, database `bdi2db` (the app's former name) |
| Schedulers | in-process, no cron: the daily push reminder (`REMINDER_TIME`, default 20:00) and the Thursday check-in nudge (`CHECKIN_REMINDER_TIME`, default 09:00) and the meditation nudge (`MEDITATION_REMINDER_TIME`, default 12:00), all in **server-local time** — set `TZ` in `.env` to pin it |
| TLS | Let's Encrypt via certbot (webroot `/home/forge/.letsencrypt`), renewed by `certbot.timer`; certificate in `/etc/letsencrypt/live/willow.jerome-arfouche.ca/` |

## Files here

| File | Purpose | Applied how |
|---|---|---|
| `deploy.conf`, `secrets.list` | Settings for `/usr/local/bin/deploy` (`/etc/deploy/apps/willow.conf`): data-volume links, daemon, port, health check; the keys of the DO secret `willow` | By hand (root); `./snapshot.sh` flags drift |
| `nginx.conf` | The vhost (`/etc/nginx/sites-available/willow.jerome-arfouche.ca`) | By hand; `./snapshot.sh` flags drift |
| `supervisord.conf` | The Express daemon (`/etc/supervisor/conf.d/daemon-910985.conf`) | By hand (`supervisorctl reread && update`); `./snapshot.sh` flags drift |
| `postgres.sql` | One-time role/database grants (run as `postgres`; set the password) | By hand |
| `env.example` | Names of the variables in the server-side `.env` | — |
| `manifest`, `snapshot.sh` | What to compare with the server, and the script | `./snapshot.sh` |

## Server layout

```
/home/forge/willow/
  .env                       rendered by the deploy from the DO secret `willow` (0600); sourced by the supervisor program
  current -> releases/<id>
  releases/<id>/             dist/ (built assets), server code, production-only node_modules, scripts/
    .env -> ../../.env
    dist/fonts -> /mnt/data-volume/willowfonts
    sounds -> /mnt/data-volume/sounds      (SOUNDS_DIR=sounds, relative to current/)
```

Schema creation runs on every start (`migrate.js`, idempotent), so there's no migrate step in the deploy.
Changing a secret: `doctl secrets set willow --region tor1 --value KEY=value` (never `update --replace`, it drops the
other keys), then run the Deploy workflow (Actions → Deploy → Run workflow): a new value reaches the server only
on a deploy.

**Back up the secret out of band.** The journal, check-ins and CBT records are encrypted with
`JOURNAL_ENC_KEY` (and `…_PREV` during rotation); a Postgres restore without those keys leaves them unreadable. Keep an
offline copy of the DO secret `willow` (DO keeps 5 versions and restores a deleted secret for 7 days).

## Deploy

1. Push to `main` → `.github/workflows/deploy.yml`: the `build` job installs, runs `pnpm run build`, reinstalls
   production-only dependencies and packs the release; the `deploy` job (environment `production`) fetches the DO
   secret, checks it against `secrets.list`, renders `.env` and pipes the release over SSH to the forced command
   `deploy willow` (key `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS`, variable `DEPLOY_HOST`, token `DO_SECRETS_TOKEN`).
2. `/usr/local/bin/deploy` (source `util/infra/deploy/`, settings `deploy.conf`): unpacks into `releases/<ts>`, links
   `.env`, the fonts and the sounds, swaps `current`, stops the daemon, waits for :9090, starts it, checks
   `https://willow…/login` locally and rolls back if that fails. Roll back by hand: `ssh forge@<host> rollback`
   with the deploy key.

**Monitoring** is off until `SENTRY_DSN`, `REMINDER_HEARTBEAT_URL` and `CHECKIN_HEARTBEAT_URL` are set in `.env`
(restart the daemon afterwards). Both heartbeats are pinged daily.

`forge` may run `supervisorctl restart|start|stop|status|update` without a password (`util/infra/droplet.md`).

## nginx

`nginx.conf` is self-contained (no Forge includes). It proxies `/` to `localhost:9090` (the Express app owns the auth
gate), blocks `*.map`, and keeps two app-specific scanner rules local (`/js/`, `/assets/js/`, `/static/` and
`secrets.json`-style probes → 444). Shared pieces come from `~/Code/util/infra/nginx/`
(`snippets/bot-mitigation.conf`, `snippets/http-redirect.conf`, the `willow_api` zone — commented out). The error log
keeps its old name, `/var/log/nginx/3264110-error.log`, because Vector and logrotate match on it.

## TLS (certbot)

```bash
certbot certonly --webroot -w /home/forge/.letsencrypt \
  -d willow.jerome-arfouche.ca -d www.willow.jerome-arfouche.ca --deploy-hook 'systemctl reload nginx'
certbot renew --dry-run --cert-name willow.jerome-arfouche.ca
```

HSTS is on droplet-wide, so an expired certificate locks visitors out: watch the dry run and an SSL-expiry monitor.
