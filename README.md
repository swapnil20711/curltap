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
- Secrets are always redacted.
- **Verify a signed session.** Don't trust a plain cookie or header: anyone can set those.
- `allow` runs once per incoming request that makes an outgoing call, so keep it fast. `next/headers` is not available in it; use the `cookies` and `headers` it receives.
- Response bodies can still hold personal data that redaction does not recognise.

## Options

`registerCurltap(options)`

| Option | Default | |
| --- | --- | --- |
| `allow` | none | Who can use curltap. Required outside development. |
| `limit` | `200` | Logs kept in memory, per user when `allow` is set. |
| `redact` | `{}` | `{ headers: [], keys: [] }` adds names to redact. `false` reveals secrets (development only). |
| `ignore` | `[]` | Strings or patterns of URLs to skip. |
| `enabled` | `true` | `false` turns it off. |

`<CurltapPanel />`

| Prop | Default | |
| --- | --- | --- |
| `endpoint` | `/api/curltap` | Log route. Include your `basePath` if you have one. |
| `enabled` | development only | Set it to use the panel outside development. |
| `defaultOpen` | `false` | Start with the panel open. |
| `redact` | `{}` | Same as above, for browser requests. |

You can also use `toCurl(log)` from `curltap` on its own.

## Limits

- The Edge runtime is not captured.
- Calls answered by Next's data cache don't appear, because no request is sent.
- Logs live in memory. With several server instances, the panel only shows calls from the instance it is connected to.
- Cross-origin browser requests are logged but not linked, since an extra header would trigger CORS preflights.
- Browser cURLs can't include `HttpOnly` cookies or headers the browser adds itself.
- Bodies are cut at 64 KB. Binary data and live streams are skipped.
- In development, anyone who can reach your dev server can read the (redacted) logs.

## License

MIT
