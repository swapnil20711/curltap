import { connection } from "next/server";
import { Playground } from "./playground";

export default async function Page() {
  await connection();
  // A server call made while rendering: it shows in the panel under "GET /".
  await fetch("http://localhost:3456/api/upstream?from=page");

  return (
    <main className="page">
      <section className="hero">
        <span className="eyebrow"><b>●</b> Next.js network logger</span>
        <h1>
          See <span className="grad">every request</span>, browser and server, in one place.
        </h1>
        <p className="lead">
          Press a button, then open the <strong>curltap</strong> panel in the corner. Server calls sit under the browser
          request that caused them, and each one has <strong>Copy as cURL</strong>.
        </p>
      </section>
      <h2>Try it</h2>
      <Playground />
      <div className="tip">
        <span>💡</span>
        <span>
          Drag the panel by its <kbd>⠿ curltap</kbd> handle, resize it from any edge, or drag the closed button
          anywhere. Double-click the bar to reset.
        </span>
      </div>
    </main>
  );
}
