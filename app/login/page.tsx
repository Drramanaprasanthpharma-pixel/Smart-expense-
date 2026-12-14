import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

async function signIn(form: FormData) {
  "use server";
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email: String(form.get("email")), password: String(form.get("password")) });
  if (error) redirect(`/login?error=${encodeURIComponent(error.message)}`);
  redirect("/dashboard");
}
async function signUp(form: FormData) {
  "use server";
  const supabase = await createClient();
  const { error } = await supabase.auth.signUp({
    email: String(form.get("email")), password: String(form.get("password")),
    options: { data: { full_name: String(form.get("name") ?? "") } },
  });
  if (error) redirect(`/login?error=${encodeURIComponent(error.message)}`);
  redirect("/login?error=Check your email to confirm your account, then sign in.");
}

export default async function Login({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const field = "w-full rounded-lg border border-slate-300 bg-white px-3 py-3 text-base text-ink";
  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-6 p-6">
      <h1 className="text-3xl font-semibold">Smart Business Finance</h1>
      <p className="text-slate-600">Sign in to see what your partners have spent and who owes whom.</p>
      {error && <p role="alert" className="rounded-lg bg-amber-100 p-3 text-sm text-amber-900">{error}</p>}
      <form className="flex flex-col gap-3">
        <input className={field} name="name" placeholder="Full name (new accounts)" autoComplete="name" />
        <input className={field} name="email" type="email" placeholder="Email" required autoComplete="email" />
        <input className={field} name="password" type="password" placeholder="Password" required minLength={8} autoComplete="current-password" />
        <button formAction={signIn} className="rounded-lg bg-ledger px-4 py-3 font-medium text-white">Sign in</button>
        <button formAction={signUp} className="rounded-lg border border-ledger px-4 py-3 font-medium text-ledger">Create account</button>
      </form>
    </main>
  );
}
