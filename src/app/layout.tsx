import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Promo Film Studio",
  description: "Collaborative review for promo films and milestone cuts.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
