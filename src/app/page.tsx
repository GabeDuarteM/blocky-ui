import { LogOut } from "lucide-react";
import { redirect } from "next/navigation";
import { logout } from "~/app/login/actions";
import { BlockyTitle } from "~/components/dashboard/blocky-title";
import { ConnectedDashboard } from "~/components/dashboard/connected-dashboard";
import { ThemeToggle } from "~/components/dashboard/theme-toggle";
import { Button } from "~/components/ui/button";
import { DEFAULT_DEMO_CONFIGURATION, demoServers } from "~/demo/config";
import { isAuthenticated } from "~/server/auth";
import { getConfiguration } from "~/server/config";
import { serverSummaries } from "~/server/config/servers";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  if (!(await isAuthenticated())) {
    redirect("/login");
  }
  const configuration = await getConfiguration();
  const servers = configuration.demoMode
    ? demoServers(DEFAULT_DEMO_CONFIGURATION.serverCount)
    : serverSummaries(configuration);

  return (
    <main className="container mx-auto max-w-5xl px-4 py-8 sm:py-10">
      <header className="mb-8 flex items-center justify-between gap-4 sm:mb-10">
        <BlockyTitle />
        <div className="flex items-center gap-2">
          <ThemeToggle />
          {configuration.auth ? (
            <form action={logout}>
              <Button
                aria-label="Log out"
                size="icon"
                type="submit"
                variant="outline"
              >
                <LogOut />
              </Button>
            </form>
          ) : null}
        </div>
      </header>

      <ConnectedDashboard servers={servers} demoMode={configuration.demoMode} />
    </main>
  );
}
