import axios from "axios";
import { connection } from "next/server";

const API = "https://jsonplaceholder.typicode.com";

type Post = { id: number; title: string; body: string };

// Runs on the server only: these calls never show in the browser's Network tab.
export default async function SsrPage() {
  await connection(); // render on every request (SSR)

  const [posts, created] = await Promise.all([
    fetch(`${API}/posts?_limit=5`, {
      cache: "no-store",
      headers: { accept: "application/json", "x-demo": "ssr" },
    }).then((res) => res.json() as Promise<Post[]>),
    axios.post<Post>(`${API}/posts`, { title: "it's from SSR", body: "hello", userId: 1 }).then((res) => res.data),
  ]);

  return (
    <main>
      <h1>SSR page</h1>
      <p>Created post #{created.id}: {created.title}</p>
      <ul>
        {posts.map((post) => <li key={post.id}>{post.title}</li>)}
      </ul>
    </main>
  );
}
