import type { Metadata } from "next";
import { connection } from "next/server";
import { Geist, Geist_Mono } from "next/font/google";
import { LocaleProvider } from "@/contexts/locale-context";
import { ThemeProvider } from "@/components/theme-provider";
import { ProgressProvider } from "@/components/progress-provider";
import { BRAND_PICTURES, PRODUCT_NAME } from "@/lib/brand";
import { httpOrigin } from "@/lib/chorus-link";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const DESCRIPTION = "AI Agent & Human collaboration platform for the AI-Driven Development Lifecycle";

/** A shared link needs the full address of its picture, and only the running server knows its own address. */
export async function generateMetadata(): Promise<Metadata> {
  await connection();
  const address = httpOrigin(process.env.NEXTAUTH_URL);
  return {
    metadataBase: address ? new URL(address) : undefined,
    title: { default: PRODUCT_NAME, template: `%s | ${PRODUCT_NAME}` },
    description: DESCRIPTION,
    icons: { apple: { url: BRAND_PICTURES.homeScreenApple, sizes: "180x180" } },
    openGraph: { title: PRODUCT_NAME, description: DESCRIPTION, type: "website", siteName: PRODUCT_NAME, images: [{ ...BRAND_PICTURES.linkPreview, alt: PRODUCT_NAME }] },
    twitter: { card: "summary_large_image" },
  };
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // suppressHydrationWarning: next-themes' pre-hydration script mutates the
    // <html> class before React hydrates, which would otherwise trip a
    // hydration mismatch on the class attribute. This suppresses that one
    // expected diff (it does not silence real mismatches on descendants).
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} antialiased`} suppressHydrationWarning>
      <body>
        <ThemeProvider>
          {/*
            ProgressProvider (top-of-page navigation loading bar) is mounted
            inside ThemeProvider so its `var(--primary)` color resolves to
            the active theme's primary — see progress-provider.tsx.
          */}
          <ProgressProvider>
            <LocaleProvider>{children}</LocaleProvider>
          </ProgressProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
