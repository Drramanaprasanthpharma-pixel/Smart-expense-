export default async function GuestUnavailable({ searchParams }: { searchParams: Promise<{ code?: string }> }) {
  const { code } = await searchParams;
  return (
    <main className="mx-auto max-w-md space-y-4 p-6">
      <h1 className="text-2xl font-semibold">Can&apos;t open the dashboard yet</h1>
      <p className="text-slate-600">Guest access could not be started. This is a one-time setup step for the app owner:</p>
      <ol className="list-decimal space-y-2 pl-5 text-sm text-slate-700">
        <li>Open the Supabase dashboard, then <b>Authentication → Sign In / Providers</b>.</li>
        <li>Turn on <b>Allow anonymous sign-ins</b> and save.</li>
        <li>Reload this page.</li>
      </ol>
      <p className="text-sm text-slate-600">To use the normal sign-in page instead, set <code className="rounded bg-slate-100 px-1">GUEST_MODE=false</code> in the app&apos;s environment settings.</p>
      {code && <p className="text-xs text-slate-400">Reference: {code}</p>}
      <a href="/dashboard" className="inline-block rounded-lg bg-ledger px-4 py-3 font-medium text-white">Try again</a>
    </main>
  );
}
