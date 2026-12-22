import { redirect } from "next/navigation";
import { LoginForm } from "~/app/login/login-form";
import { BlockyTitle } from "~/components/dashboard/blocky-title";
import { isAuthenticated } from "~/server/auth";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  if (await isAuthenticated()) {
    redirect("/");
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 px-4">
      <BlockyTitle />
      <LoginForm />
    </main>
  );
}
