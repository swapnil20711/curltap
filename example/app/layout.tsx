import { CurltapPanel } from "curltap/react";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <CurltapPanel />
      </body>
    </html>
  );
}
