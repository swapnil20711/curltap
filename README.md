# curltap

See every network request your Next.js app makes, from the browser **and** the server, in one panel. Server calls are nested under the browser request that triggered them, and each one has a **Copy as cURL** button.

```
browser GET  /api/orders                200  87ms
  server GET  api.shop.com/v1/orders    200  30ms   ← fetch
  server POST api.shop.com/v1/prices    200  35ms   ← axios
```

- Captures `fetch` and XHR in the browser, `fetch` and `http`/`https` on the server. **axios works with no setup.**
- Covers server components, route handlers and server actions.
- Redacts secrets by default.
- Off in production unless you choose who can see it.
- No runtime dependencies.

**Docs and demo:** https://swapnil20711.github.io/curltap/

If curltap saves you time, please [star it on GitHub](https://github.com/swapnil20711/curltap). Found a bug or want a feature? [Open an issue](https://github.com/swapnil20711/curltap/issues).

## Setup

Needs Next.js 15 or later (App Router) and Node 20 or later.

```bash
npm install curltap
```

**1. `instrumentation.ts`** (project root, or `src/` if you use it)

```ts
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { registerCurltap } = await import("curltap/server");
    registerCurltap();
  }
}
```

**2. `app/api/curltap/route.ts`**

```ts
export { GET, DELETE } from "curltap/next";
```

**3. `app/layout.tsx`**

```tsx
import { CurltapPanel } from "curltap/react";

// inside <body>, after {children}
<CurltapPanel />
```

Run `next dev` and click the **curltap** button at the bottom right.

## Get the cURL for a server-side (SSR) call

These calls never appear in the browser's Network tab. With curltap set up, the page needs no extra code:

```tsx
// app/posts/page.tsx
export default async function Page() {
  const res = await fetch("https://jsonplaceholder.typicode.com/posts?_limit=5", {
    cache: "no-store",
    headers: { accept: "application/json" },
  });
  const posts: { id: number; title: string }[] = await res.json();
  return <ul>{posts.map((p) => <li key={p.id}>{p.title}</li>)}</ul>;
}
```

Open the page, then the panel. Under **GET /posts**, click the `server` row and press **Copy as cURL**:

```bash
curl 'https://jsonplaceholder.typicode.com/posts?_limit=5' \
  -H 'accept: application/json'
```

## What gets captured

| Call made from | Captured | Shown under |
| --- | --- | --- |
| Client component (`fetch`, axios, XHR) | Yes | Its own row |
| Server component | Yes | The page, or the `<Link>` navigation that loaded it |
| Route handler | Yes | The browser request that called it |
| Server action | Yes | The action's `POST` |
| Edge runtime | No | |
| Database drivers, gRPC/HTTP2, WebSocket messages | No | |
| Libraries using the `undici` package directly | No | |

Requests that reach your API from outside the browser, such as Postman or webhooks, don't get their own row. The calls your route makes while handling them do.

## Show it to some users only

Outside development, curltap stays off until you pass `allow`. Return a stable user id to allow someone, or a falsy value to deny them.

```ts
registerCurltap({
  allow: async ({ cookies }) => {
    const user = await verifySession(cookies.session); // your auth
    return user?.role === "qa" ? user.id : null;
  },
});
```

```tsx
<CurltapPanel enabled />
```

- For everyone else the log route returns 404, nothing is recorded, and the panel code is not downloaded.
- Each user sees only the server calls made while handling their own requests.
- Secrets are redacted unless you pass `redact: false`. That applies in production too, so everyone `allow` accepts would see real tokens and cookies.
- **Verify a signed session.** Don't trust a plain cookie or header: anyone can set those.
- `allow` runs once per incoming request that makes an outgoing call, so keep it fast. `next/headers` is not available in it; use the `cookies` and `headers` it receives.
- Response bodies can still hold personal data that redaction does not recognise.

## Options

`registerCurltap(options)`

| Option | Default | |
| --- | --- | --- |
| `allow` | none | Who can use curltap. Required outside development. |
| `limit` | `200` | Logs kept in memory, per user when `allow` is set. |
| `redact` | `{}` | `{ headers: [], keys: [] }` adds names to redact. `false` reveals secrets, in every environment. |
| `ignore` | `[]` | Strings or patterns of URLs to skip. |
| `enabled` | `true` | `false` turns it off. |

`<CurltapPanel />`

| Prop | Default | |
| --- | --- | --- |
| `endpoint` | `/api/curltap` | Log route. Include your `basePath` if you have one. |
| `enabled` | development only | Set it to use the panel outside development. |
| `defaultOpen` | `false` | Start with the panel open. |
| `redact` | `{}` | Same as above, for browser requests. |

Drag the panel by its **⠿ curltap** handle to move it, and drag any edge or corner to resize it. When it's closed, drag the **curltap** button anywhere. Both remember their place per site. Double-click the bar to put the panel back in the corner.

## Use the cURL builder on its own

```ts
import { curlWarnings, toCurl } from "curltap";

const request = {
  method: "POST",
  url: "https://api.example.com/orders",
  requestHeaders: [["content-type", "application/json"]] as [string, string][],
  requestBody: { kind: "text" as const, text: '{"item":"book"}' },
};

toCurl(request); // shell-safe command
curlWarnings(request); // reasons it may not replay exactly, e.g. a truncated body
```

## How it works

- **Server:** `registerCurltap()` wraps `fetch` and Node's `http`/`https` once at startup. Each incoming request gets an `AsyncLocalStorage` context, so every outgoing call knows which request caused it.
- **Linking:** same-origin browser requests carry an `x-curltap-id` header, which the server attaches to the calls it makes.
- **Panel:** server logs stream from the route to the panel over server-sent events. The panel lives in a shadow DOM, so its styles and yours don't affect each other.
- **Safety:** if curltap fails to record a request, your request still goes through.

## Troubleshooting

**"No server logs: /api/curltap is not responding".** Check that the route file exists, and that `instrumentation.ts` is next to your `app` folder (inside `src/` if you use it). Restart `next dev` after adding it. If you use `basePath`, pass `endpoint="/your-base/api/curltap"`.

**A server call is marked `cached`.** Next answered it from its cache or reused another identical call, so no request was sent. Use `cache: "no-store"` to force a real request.

**A server call is missing.** Pages rendered at build time make no calls when opened. With several server instances, the call may have been made on another one (see Limits). If the panel says it is still connecting, close some tabs of the site and reload.

**A browser request has no server calls under it.** If it is marked `prefetch`, it is a `<Link>` prefetch, which usually loads no data.

**The cURL returns 401.** Secrets are replaced with `REDACTED`. Fill them in, or turn redaction off with `registerCurltap({ redact: false })` for server requests and `<CurltapPanel redact={false} />` for browser requests.

**Nothing shows in production.** You need both `allow` on the server and `<CurltapPanel enabled />`.

## Limits

- The Edge runtime is not captured.
- Calls answered by Next's cache show with a `cached` label. Their cURL shows the request that would have been sent.
- Logs live in memory. With several server instances, the panel only shows calls from the instance it is connected to.
- Cross-origin browser requests are logged but not linked, since an extra header would trigger CORS preflights.
- Browser cURLs can't include `HttpOnly` cookies or headers the browser adds itself.
- Bodies are cut at 64 KB. Binary data and live streams are skipped.
- In development, anyone who can reach your dev server can read the logs, including secrets if you pass `redact: false`.

## License

MIT
