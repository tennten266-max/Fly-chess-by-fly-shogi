import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Chess Review",
  description: "Personal local chess game review powered by Stockfish",
  icons: { icon: "/favicon.svg" },
};

export const viewport: Viewport = {
  themeColor: "#312e2b",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ja">
      <body>{children}</body>
    </html>
  );
}
