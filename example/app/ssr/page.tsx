import axios from "axios";
import { connection } from "next/server";

const API = "https://jsonplaceholder.typicode.com";

type Post = { id: number; title: string; body: string };

// Runs on the server only: these calls never show in the browser's Network tab.
export default async function PostsPage() {
  await connection(); // render on every request (SSR)

  const [posts, created] = await Promise.all([
    fetch(`${API}/posts?_limit=6`, {
      cache: "no-store",
      headers: { accept: "application/json", "x-demo": "ssr" },
    }).then((res) => res.json() as Promise<Post[]>),
    axios.post<Post>(`${API}/posts`, { title: "it's from SSR", body: "hello", userId: 1 }).then((res) => res.data),
  ]);

  return (
    <main className="page">
      <h1>Posts</h1>
      <div className="banner">
        <span>⚡</span>
        <span>Rendered on the server with two calls to JSONPlaceholder (fetch + axios). Created post #{created.id}. Open the panel to see both.</span>
      </div>
      <div className="list">
        {posts.map((post) => (
          <article key={post.id} className="item">
            <h3>{post.title}</h3>
            <p>{post.body}</p>
          </article>
        ))}
      </div>
    </main>
  );
}
