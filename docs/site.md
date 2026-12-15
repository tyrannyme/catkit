# The website

`site/` is [catkit.tyranny.me](https://catkit.tyranny.me): static files in `site/public/`, served
by a Cloudflare Worker. There is nothing to build.

Look at it with any static server, or with `wrangler dev` from `site/`, which also applies
`_headers` and the 404 page.

`.github/workflows/site.yml` deploys it when `site/` changes on `main`. That needs the
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets; without them, as in a fork, the
workflow does nothing. To deploy by hand, from a machine where
[Wrangler](https://developers.cloudflare.com/workers/wrangler/) is signed in:

```sh
cd site && wrangler deploy
```
