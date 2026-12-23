import type { Metadata, Viewport } from "next";
// Add these exports to app/layout.tsx. Copy web/public/ contents into public/.
export const metadata: Metadata = {
  title: "BDrive",
  applicationName: "BDrive",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/favicon.svg", type: "image/svg+xml" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180" }],
  },
  // Configure metadataBase with the domain before setting OG metadata.
};
export const viewport: Viewport = { themeColor: "#DE1436" };
