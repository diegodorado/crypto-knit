# Moving ceiborg.com to Cloudflare

Plan, not done yet (written 2026-12-17). Waiting on access to the site's files and to the
domain's registrar.

## Why

- pixinit already runs on Cloudflare (`yarn deploy:cf`, https://pixinit.diegodorado.workers.dev)
  with short links and link previews. On its own domain its preview images would also be cached;
  a `workers.dev` address has no cache.
- A Worker can only use a domain whose DNS is on Cloudflare (serving one subdomain with the DNS
  elsewhere needs the Business plan). diegodorado.com's DNS is on Netlify, so ceiborg.com is the
  candidate.
- ceiborg.com is static (nothing dynamic, no email @ceiborg.com), so it can leave NutHost
  entirely: Cloudflare serves static files on the free plan (unlimited requests and bandwidth,
  up to 20,000 files and 25 MB a file). Its PHP was broken anyway: the cPanel handler points at
  PHP 7.3, which the host no longer has, so every `.php` gets a 404.

## Where things are now

| What | Where |
|---|---|
| Domain registration | DonWeb / Dattatec (renewal until 2028-06) |
| DNS | NutHost (`dns1`/`dns2.servidoraweb.net`) |
| Web hosting | NutHost, cPanel (https://ceiborg.com:2083), FTP `ftp.ceiborg.com` |
| pixinit (long links) | `ceiborg.com/pixinit/`, deployed with `yarn build && yarn upload` |
| pixinit (short links) | `pixinit.diegodorado.workers.dev`, deployed with `yarn deploy:cf` |

## What's needed first

- [ ] **The site's files**: a local copy, or downloaded over FTP from `public_html/`. FTP from
  home was blocked on 2026-12-17, most likely the host's firewall after many FTP logins in a short
  time; it usually lifts by itself within hours to a day, or NutHost support can lift it.
- [ ] **The DonWeb login**, to change the nameservers.
- [ ] (Optional) the cPanel password: not needed for the move, only to look around before
  cancelling.

## Steps

1. **Copy the site** (`public_html/`, without `pixinit/`, which is built from this repo) into a
   folder for the Cloudflare deploy. Check it for anything dynamic after all: `.php` files,
   forms posting to the server, `.htaccess` rules worth keeping (redirects).
2. **Add ceiborg.com in the Cloudflare dashboard**: Add a domain, Free plan. Cloudflare imports
   the current DNS records. Nothing changes yet.
3. **Check the imported records** against NutHost's: the site's `A` record (167.250.5.7) and
   anything else in use. The NutHost mail records can go (no email @ceiborg.com).
4. **Change the nameservers at DonWeb** to the two Cloudflare shows. The site keeps loading from
   NutHost through the change (the imported records still point there). Takes a few hours to
   spread; Cloudflare emails when the domain is active.
5. **Deploy the site and pixinit to Cloudflare**, in this repo or one next to it:
   - the static site at `ceiborg.com`;
   - pixinit at `ceiborg.com/pixinit/` (as now) or `pixinit.ceiborg.com`;
   - the short-link Worker on that domain, so links read `ceiborg.com/…/p/<id>`.
   Then switch the domain's records from NutHost's server to Cloudflare.
6. **Check**: the site, pixinit, a short link and its preview (paste one in WhatsApp or Slack),
   HTTPS.
7. **Cancel NutHost** when everything works. Retire `yarn upload` (FTP) or keep it only while
   NutHost lasts.

## Decide when doing it

- pixinit at `ceiborg.com/pixinit/` or `pixinit.ceiborg.com`. The path keeps old long links
  working without redirects; the subdomain is shorter for short links. Either way, old
  `ceiborg.com/pixinit/#…` links must keep opening.
- One Cloudflare project for both the site and pixinit, or two.

## Pending in the working tree (not deployed, not committed)

On the Cloudflare build the address bar only shows a link that has a preview: while drawing the
address is the plain page (the pattern is kept in localStorage), after Share it is the short
link until the next edit, an old long link loads and drops its `#`. The ceiborg build keeps the
pattern in the `#`. Deploy with `yarn deploy:cf`, try it in a browser, then commit.
