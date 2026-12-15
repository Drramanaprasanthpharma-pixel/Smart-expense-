import { createServerClient, type CookieOptions } from "@supabase/ssr";
type CookieToSet = { name: string; value: string; options: CookieOptions };
import { NextResponse, type NextRequest } from "next/server";
import { isGuestMode } from "@/lib/guest";

export async function middleware(req: NextRequest) {
  let res = NextResponse.next({ request: req });
  const supabase = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => req.cookies.getAll(),
      setAll: (list: CookieToSet[]) => {
        list.forEach(({ name, value }) => req.cookies.set(name, value));
        res = NextResponse.next({ request: req });
        list.forEach(({ name, value, options }) => res.cookies.set(name, value, options));
      },
    },
  });
  const { data: { user } } = await supabase.auth.getUser(); // validates the session server-side
  const path = req.nextUrl.pathname;
  const guest = isGuestMode();
  const isPublic = ["/login", "/signup", "/forgot-password", "/auth", "/guest", "/guest-unavailable"].some((p) => path === p || path.startsWith(p + "/"));

  if (!user && !isPublic) {
    if (guest) {
      // One controlled place creates the guest session, so page loads never race each other.
      const url = new URL("/guest/start", req.url);
      url.searchParams.set("next", path + req.nextUrl.search);
      return NextResponse.redirect(url);
    }
    return NextResponse.redirect(new URL("/login", req.url));
  }
  if (user && (path === "/login" || path === "/signup")) return NextResponse.redirect(new URL("/dashboard", req.url));
  return res;
}
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|ocr/|.*\\.(?:svg|png|jpg|ico)$).*)"] };
