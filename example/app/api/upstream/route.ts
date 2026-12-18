// Stands in for a third-party API.
export async function GET(req: Request) {
  return Response.json({ from: new URL(req.url).searchParams.get("from") });
}
export async function POST(req: Request) {
  return Response.json({ received: await req.json() });
}
