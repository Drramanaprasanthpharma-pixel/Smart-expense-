import { AuthForm } from "@/components/auth";

export default async function Page({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-5 p-6">
      <h1 className="text-3xl font-semibold">Reset your password</h1>
      <p className="text-slate-600">Enter your email and we will send you a reset link.</p>
      <AuthForm mode="forgot" notice={error} />
    </main>
  );
}
