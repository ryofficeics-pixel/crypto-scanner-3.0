import type { Metadata, Viewport } from "next";
import "./globals.css";

// manifest.json and icon files were referenced in v5 but never existed in public/ (404s); references removed.
export const metadata: Metadata = {
  title: "Crypto Scanner 4.2",
  description: "Evidence-based spot and perpetual futures research scanner",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "CryptoScan"
  }
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0B1220"
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
