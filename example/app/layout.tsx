import type { Metadata } from "next";
import Link from "next/link";
import { CurltapPanel } from "curltap/react";
import "./globals.css";

export const metadata: Metadata = {
  title: "curltap playground",
  description: "Try curltap: every browser and server request in one panel, with Copy as cURL.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <nav className="nav">
          <Link href="/" className="logo">
            <span className="logo-mark">⌁</span> curltap playground
          </Link>
          <div className="nav-links">
            <Link href="/">Playground</Link>
            <Link href="/ssr">Posts</Link>
            <Link href="/users">Users</Link>
            <a href="https://github.com/swapnil20711/curltap" target="_blank" rel="noreferrer">GitHub</a>
          </div>
        </nav>
        {children}
        <CurltapPanel />
      </body>
    </html>
  );
}
