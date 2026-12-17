// pixinit on Cloudflare: the app's static files (dist-cf, served by the platform), plus short links.
//
//   POST /api/share              the pattern text (what a long link has after the #)
//                                → { id, url, hasPreview }
//   POST /api/share/<id>/preview the pattern knitted, as the app draws it: a JPEG, taken once
//   GET  /p/<id>                 the app, with link-preview tags and the pattern in the page
//   GET  /p/<id>/image           the preview: the knitted one, or else the pattern drawn flat
//                                (/p/<id>.png, the first links' address, is the same)
//
// Patterns are kept in KV under their id, previews under `preview:<id>` (worker/share.ts).
// Everything else is a static file.

import { decodeState, type PatternState } from '../src/pattern.ts'
import {
  describe,
  ID_PATTERN,
  MAX_PATTERN_TEXT,
  MAX_PREVIEW_BYTES,
  metaTags,
  previewPng,
  previewProblem,
  shareId,
} from './share.ts'

interface Env {
  ASSETS: Fetcher
  SHARES: KVNamespace
}

const PAGE = new RegExp(`^/p/(${ID_PATTERN})$`)
const IMAGE = new RegExp(`^/p/(${ID_PATTERN})(?:/image|\\.png)$`)
const UPLOAD = new RegExp(`^/api/share/(${ID_PATTERN})/preview$`)
/** Stored patterns and previews never change: KV may keep them at the edge this long. */
const KV_CACHE_TTL = 86400
const previewKey = (id: string) => `preview:${id}`

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** A stored pattern, decoded; null if there's none under the id (or it no longer decodes). */
async function load(env: Env, id: string): Promise<{ text: string; state: PatternState } | null> {
  const text = await env.SHARES.get(id, { cacheTtl: KV_CACHE_TTL })
  if (text === null) return null
  try {
    return { text, state: await decodeState(text) }
  } catch {
    return null
  }
}

const hasPreview = async (env: Env, id: string) => (await env.SHARES.get(previewKey(id))) !== null

async function share(request: Request, env: Env, url: URL): Promise<Response> {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_PATTERN_TEXT) return json({ error: 'too long' }, 413)
  const text = (await request.text()).trim().replace(/^#/, '')
  if (!text || text.length > MAX_PATTERN_TEXT) return json({ error: 'no pattern' }, 400)
  try {
    await decodeState(text)
  } catch (e) {
    return json({ error: `not a pattern: ${(e as Error).message}` }, 400)
  }
  // the same pattern gets the same id; on the rare clash with another one, a longer id
  let id = await shareId(text)
  let stored = await env.SHARES.get(id)
  if (stored !== null && stored !== text) {
    id = await shareId(text, 9)
    stored = await env.SHARES.get(id)
  }
  if (stored === null) await env.SHARES.put(id, text)
  return json({ id, url: `${url.origin}/p/${id}`, hasPreview: stored !== null && (await hasPreview(env, id)) })
}

/** The knitted preview of a stored pattern, from the app; the first one sent stays. */
async function upload(request: Request, env: Env, id: string): Promise<Response> {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_PREVIEW_BYTES) return json({ error: 'too big' }, 413)
  if ((await env.SHARES.get(id)) === null) return json({ error: 'no such pattern' }, 404)
  if (await hasPreview(env, id)) return json({ ok: true, kept: 'the first one' })
  const bytes = new Uint8Array(await request.arrayBuffer())
  const problem = previewProblem(bytes)
  if (problem) return json({ error: problem }, 400)
  await env.SHARES.put(previewKey(id), bytes)
  return json({ ok: true })
}

/** The app's page with the pattern's preview tags, and the pattern itself for the app to open. */
async function page(request: Request, env: Env, url: URL, id: string): Promise<Response> {
  const index = await env.ASSETS.fetch(new Request(new URL('/', url), request))
  const found = await load(env, id)
  const headers = new Headers(index.headers)
  headers.set('cache-control', 'no-cache')
  const response = new Response(index.body, { status: found ? 200 : 404, headers })
  if (!found) return response
  const tags = metaTags(found.state, `${url.origin}/p/${id}`, `${url.origin}/p/${id}/image`)
  return new HTMLRewriter()
    .on('title', { element: (e) => e.setInnerContent(`pixinit · ${describe(found.state)}`) })
    .on('head', {
      element: (e) => {
        e.append(tags, { html: true })
        // read by the app on load (app.ts); the text is base64url, digits and a few marks
        e.append(`<script type="text/plain" id="sharedPattern">${found.text}</script>`, { html: true })
      },
    })
    .transform(response)
}

/**
 * The knitted preview, kept for good; without one, the flat drawing, which a knitted one sent
 * later replaces (so it isn't kept long).
 */
async function image(env: Env, id: string): Promise<Response> {
  const knitted = await env.SHARES.get(previewKey(id), { type: 'arrayBuffer', cacheTtl: KV_CACHE_TTL })
  if (knitted)
    return new Response(knitted, {
      headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=31536000, immutable' },
    })
  const found = await load(env, id)
  if (!found) return new Response('Not found', { status: 404 })
  return new Response(await previewPng(found.state), {
    headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=300' },
  })
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/api/share')
      return request.method === 'POST' ? share(request, env, url) : json({ error: 'POST a pattern' }, 405)
    const up = UPLOAD.exec(url.pathname)
    if (up) return request.method === 'POST' ? upload(request, env, up[1]) : json({ error: 'POST a JPEG' }, 405)
    const img = IMAGE.exec(url.pathname)
    if (img) return image(env, img[1])
    const p = PAGE.exec(url.pathname)
    if (p) return page(request, env, url, p[1])
    return env.ASSETS.fetch(request)
  },
}
