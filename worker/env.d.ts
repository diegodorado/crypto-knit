// The few Workers runtime types the Worker uses. The rest (Request, Response, crypto, streams)
// come from the DOM types, which the code it shares with the app (src/) needs anyway; the full
// workers types would clash with those.
export {}

declare global {
  interface Fetcher {
    fetch(request: Request): Promise<Response>
  }

  interface KVNamespace {
    get(key: string, options?: { cacheTtl?: number }): Promise<string | null>
    put(key: string, value: string): Promise<void>
  }

  interface ExecutionContext {
    waitUntil(promise: Promise<unknown>): void
  }

  interface CacheStorage {
    readonly default: Cache
  }

  interface HTMLRewriterElement {
    append(content: string, options?: { html?: boolean }): HTMLRewriterElement
    setInnerContent(content: string, options?: { html?: boolean }): HTMLRewriterElement
  }

  class HTMLRewriter {
    on(selector: string, handlers: { element?(element: HTMLRewriterElement): void }): HTMLRewriter
    transform(response: Response): Response
  }
}
