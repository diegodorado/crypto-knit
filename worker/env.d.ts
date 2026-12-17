// The few Workers runtime types the Worker uses. The rest (Request, Response, crypto, streams)
// come from the DOM types, which the code it shares with the app (src/) needs anyway; the full
// workers types would clash with those.
export {}

declare global {
  interface Fetcher {
    fetch(request: Request): Promise<Response>
  }

  interface KVNamespace {
    get(key: string, options?: { type?: 'text'; cacheTtl?: number }): Promise<string | null>
    get(key: string, options: { type: 'arrayBuffer'; cacheTtl?: number }): Promise<ArrayBuffer | null>
    put(key: string, value: string | ArrayBuffer | ArrayBufferView): Promise<void>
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
