// Serves the payment scanner's public Supabase settings from the same env vars the
// Next.js app already uses, so no keys are committed and nothing is configured twice.
export const dynamic = "force-dynamic";

export function GET() {
  const config = {
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
    supabaseAnonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
  };
  return new Response(`window.PAYMENT_SCANNER_CONFIG = ${JSON.stringify(config)};\n`, {
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
