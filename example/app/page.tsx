import { connection } from "next/server";
import { Buttons } from "./buttons";

export default async function Page() {
  await connection();
  await fetch("http://localhost:3456/api/upstream?from=page");
  return (
    <main>
      <h1>curltap example</h1>
      <Buttons />
    </main>
  );
}
