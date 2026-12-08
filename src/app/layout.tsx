import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import "./globals.css";

const title = "Promo Studio";
const description = "Review promo films frame by frame with your team and your agents.";

// Read at request time: social cards need absolute image URLs, and the build doesn't know the host.
export async function generateMetadata(): Promise<Metadata> {
  await connection();
  return {
    metadataBase: new URL(process.env.PROMO_STUDIO_URL ?? "http://localhost:3000"),
    title,
    description,
    openGraph: { title, description, siteName: title, type: "website" },
    twitter: { card: "summary_large_image", title, description },
  };
}

export const viewport: Viewport = {
  themeColor: "#eef2f5",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
