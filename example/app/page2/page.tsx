import { connection } from "next/server";

export default async function Page() {
  await connection();
  await fetch("http://localhost:3456/api/upstream?from=page2");
  return <h1>Page 2</h1>;
}
