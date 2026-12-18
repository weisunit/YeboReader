import type { Metadata, Viewport } from "next";
import "./globals.css";
import { APP_NAME, DESCRIPTION } from "@/lib/brand";
import { Pwa } from "@/components/Pwa";

export const metadata: Metadata = {
  title: {
    default: APP_NAME,
    template: `%s · ${APP_NAME}`,
  },
  applicationName: APP_NAME,
  description: DESCRIPTION,
  appleWebApp: { capable: true, title: APP_NAME },
  icons: { apple: "/readers-192.png" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fafaf9" },
    { media: "(prefers-color-scheme: dark)", color: "#0c0a09" },
  ],
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body className="antialiased">
        <Pwa />
        {children}
      </body>
    </html>
  );
}
