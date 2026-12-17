import { createServerClient, type CookieOptions } from "@supabase/ssr";
type CookieToSet = { name: string; value: string; options: CookieOptions };
import { NextResponse, type NextRequest } from "next/server";

export async function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname;
  const isPublic = ["/login", "/signup", "/forgot-password", "/auth", "/scanner", "/api/scanner-config"].some(
    (p) => path === p || path.startsWith(p + "/"),
  );

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  // Missing Supabase configuration must not crash public pages at the edge.
  // Protected pages fail closed and send the user to sign-in.
  if (!supabaseUrl || !supabaseAnonKey) {
    if (isPublic) return NextResponse.next();
    return NextResponse.redirect(new URL("/login?error=auth_unavailable", req.url));
  }

  let res = NextResponse.next({ request: req });

  try {
    const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
      cookies: {
        getAll: () => req.cookies.getAll(),
        setAll: (list: CookieToSet[]) => {
          list.forEach(({ name, value }) => req.cookies.set(name, value));
          res = NextResponse.next({ request: req });
          list.forEach(({ name, value, options }) => res.cookies.set(name, value, options));
        },
      },
    });

    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();

    // Treat auth lookup failures as unauthenticated; never let an upstream
    // Supabase/network exception turn every request into a Vercel 500.
    if (error && !isPublic) {
      return NextResponse.redirect(new URL("/login?error=auth_unavailable", req.url));
    }

    if (!user && !isPublic) {
      return NextResponse.redirect(new URL("/login", req.url));
    }

    if (user && (path === "/login" || path === "/signup")) {
      return NextResponse.redirect(new URL("/dashboard", req.url));
    }

    return res;
  } catch (error) {
    console.error("Supabase middleware authentication failed:", error);
    if (isPublic) return res;
    return NextResponse.redirect(new URL("/login?error=auth_unavailable", req.url));
  }
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|ico)$).*)"],
};
