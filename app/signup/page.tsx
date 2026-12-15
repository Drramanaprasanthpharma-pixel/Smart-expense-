import { AuthForm } from "@/components/auth";

export default async function Page({ searchParams }: { searchParams: Promise<{ error?: string; next?: string }> }) {
  const { error, next } = await searchParams;
  const safeNext = next && next.startsWith("/") && !next.startsWith("//") ? next : "/dashboard";
  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-5 p-6">
      <h1 className="text-3xl font-semibold">Create your account</h1>
      <p className="text-slate-600">We will email you a link to confirm your address.</p>
      <AuthForm mode="signup" notice={error} next={safeNext} />
    </main>
  );
}
