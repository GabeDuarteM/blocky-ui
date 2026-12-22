import { Geist, Jersey_15 } from "next/font/google";
import { Toaster } from "sonner";
import { Pattern } from "~/components/dashboard/pattern";
import { isAuthenticated } from "~/server/auth";
import { getConfiguration } from "~/server/config";
import { TRPCReactProvider } from "~/trpc/react";

import "../styles/globals.css";
import { DemoModeProvider } from "~/components/dashboard/demo-mode";
import { ThemeScript } from "~/components/theme-script";
import { cn } from "~/lib/utils";

export async function generateMetadata() {
  const [{ instanceName }, authenticated] = await Promise.all([
    getConfiguration(),
    isAuthenticated(),
  ]);

  return {
    title:
      instanceName && authenticated ? `BlockyUI @ ${instanceName}` : "BlockyUI",
    description: "A modern UI for Blocky DNS",
    icons: {
      icon: [
        {
          url: "/icon",
          type: "image/png",
        },
      ],
    },
  };
}

const geist = Geist({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-geist",
});

const jersey15 = Jersey_15({
  subsets: ["latin"],
  weight: "400",
  display: "swap",
  variable: "--font-jersey15",
});

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { demoMode } = await getConfiguration();

  return (
    <html
      className={cn(geist.variable, jersey15.variable, "font-sans")}
      lang="en"
      suppressHydrationWarning
    >
      <head>
        <ThemeScript />
      </head>
      <body>
        {demoMode ? (
          <DemoModeProvider>{children}</DemoModeProvider>
        ) : (
          <TRPCReactProvider>{children}</TRPCReactProvider>
        )}
        <Toaster />
        <Pattern />
      </body>
    </html>
  );
}
