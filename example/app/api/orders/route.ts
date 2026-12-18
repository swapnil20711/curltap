import axios from "axios";

const API = "http://localhost:3456/api/upstream";

export async function GET() {
  const [viaFetch, viaAxios] = await Promise.all([
    fetch(`${API}?from=fetch`, { headers: { authorization: "Bearer demo" } }).then((r) => r.json()),
    axios.post(API, { item: "it's a book", password: "demo" }).then((r) => r.data),
  ]);
  return Response.json({ viaFetch, viaAxios });
}
