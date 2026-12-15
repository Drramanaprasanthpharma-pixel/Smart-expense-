import { joinAction } from "./actions";

export default async function Join({ searchParams }: { searchParams: Promise<{ code?: string; error?: string }> }) {
  const { code, error } = await searchParams;
  return (
    <main className="mx-auto max-w-md space-y-5 p-6">
      <div><p className="text-xs font-semibold uppercase tracking-widest text-ledger">Smart Business Finance</p><h1 className="mt-1 text-2xl font-semibold">Join your business team</h1><p className="mt-2 text-slate-600">Enter your name and the invitation code from the business owner. You will then see the same dashboard as the rest of the team.</p></div>
      {error && <p role="alert" className="rounded-lg bg-amber-100 p-3 text-sm text-amber-900">{error}</p>}
      <form action={joinAction} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
        <label className="block text-sm font-medium" htmlFor="name">Your name</label>
        <input id="name" name="name" required maxLength={80} autoComplete="name" className="w-full rounded-lg border border-slate-300 bg-white px-3 py-3 text-base text-ink" />
        <label className="block text-sm font-medium" htmlFor="code">Invitation code</label>
        <input id="code" name="code" required defaultValue={code ?? ""} autoCapitalize="characters" autoComplete="off" placeholder="XXXX-XXXX-XXXX-XXXX" className="w-full rounded-lg border border-slate-300 bg-white px-3 py-3 font-mono text-base uppercase text-ink" />
        <button type="submit" className="w-full rounded-lg bg-ledger px-4 py-3 font-medium text-white">Join team</button>
      </form>
    </main>
  );
}
