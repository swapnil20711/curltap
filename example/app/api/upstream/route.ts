// Stands in for a third-party API. Add ?status=500 to make it fail.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const status = Number(url.searchParams.get("status")) || 200;
  if (status >= 400) return Response.json({ error: "Upstream exploded" }, { status });
  return Response.json({ from: url.searchParams.get("from"), at: new Date().toISOString() });
}
export async function POST(req: Request) {
  return Response.json({ received: await req.json() });
}
