import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { isGuestMode, safeNext } from "@/lib/guest";

// Creates the anonymous session once, then sends the visitor on to where they were going.
export async function GET(req: NextRequest) {
  if (!isGuestMode()) return NextResponse.redirect(new URL("/login", req.url));
  const next = safeNext(req.nextUrl.searchParams.get("next"));
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    const { error } = await supabase.auth.signInAnonymously();
    if (error) {
      const url = new URL("/guest-unavailable", req.url);
      url.searchParams.set("code", error.code ?? String(error.status ?? "error"));
      return NextResponse.redirect(url);
    }
  }
  return NextResponse.redirect(new URL(next, req.url));
}
