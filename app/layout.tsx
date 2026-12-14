import "./globals.css";
import type { Metadata, Viewport } from "next";

export const metadata: Metadata = { title: "Smart Business Finance", description: "Shared expenses, ownership and settlements for business partners" };
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (<html lang="en"><body className="min-h-screen font-sans">{children}</body></html>);
}
