import { connection } from "next/server";

type User = { id: number; name: string; email: string; company: { name: string } };

export default async function UsersPage() {
  await connection();
  const users: User[] = await fetch("https://jsonplaceholder.typicode.com/users", { cache: "no-store" }).then((r) => r.json());

  return (
    <main className="page">
      <h1>Users</h1>
      <div className="banner"><span>⚡</span><span>One server call to JSONPlaceholder while rendering. Copy it as cURL from the panel.</span></div>
      <div className="grid">
        {users.map((u) => (
          <div key={u.id} className="item user">
            <span className="avatar">{u.name.split(" ").map((w) => w[0]).slice(0, 2).join("")}</span>
            <div>
              <h3>{u.name}</h3>
              <p>{u.company.name} · {u.email.toLowerCase()}</p>
            </div>
          </div>
        ))}
      </div>
    </main>
  );
}
