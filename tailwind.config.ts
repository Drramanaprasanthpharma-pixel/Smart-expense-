import type { Config } from "tailwindcss";
export default {
  darkMode: "media",
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: { extend: { colors: { ink: "#14213d", ledger: "#0f766e", paper: "#f7f7f2" } } },
  plugins: [],
} satisfies Config;
