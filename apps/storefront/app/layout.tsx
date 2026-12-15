import type { Metadata } from "next";
import type { ReactNode } from "react";
import { SiteFooter, SiteHeader } from "@/components/site/header";
import { Providers } from "@/components/site/providers";
import { getStoreInfo } from "@/lib/catalog";
import { SITE_URL } from "@/lib/site-url";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  const { storeName } = await getStoreInfo();
  return {
    metadataBase: new URL(SITE_URL),
    title: { default: storeName, template: `%s · ${storeName}` },
    description: `Shop ${storeName}`,
  };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const { storeName } = await getStoreInfo();
  return (
    <html lang="en">
      <body className="flex min-h-dvh flex-col antialiased">
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:rounded focus:bg-background focus:p-2">
          Skip to content
        </a>
        <Providers>
          <SiteHeader />
          <div id="main" className="flex-1">{children}</div>
          <SiteFooter storeName={storeName} />
        </Providers>
      </body>
    </html>
  );
}
