import axios from "axios";

const API = "http://localhost:3456/api/upstream";

export async function GET(req: Request) {
  if (new URL(req.url).searchParams.has("fail")) {
    const res = await fetch(`${API}?from=orders&status=500`);
    return Response.json({ error: "Orders service failed", upstream: res.status }, { status: 502 });
  }
  const [viaFetch, viaAxios] = await Promise.all([
    fetch(`${API}?from=fetch`, { headers: { authorization: "Bearer demo" } }).then((r) => r.json()),
    axios.post(API, { item: "it's a book", qty: 2 }).then((r) => r.data),
  ]);
  return Response.json({ viaFetch, viaAxios });
}
