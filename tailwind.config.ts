import type { Config } from "tailwindcss";

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        vault: {
          ink: "var(--cv-text)", muted: "var(--cv-muted)", line: "var(--cv-line)",
          mist: "var(--cv-bg)", cyan: "var(--cv-primary)", blue: "var(--cv-primary)",
        },
        slate: {
          50: "var(--cv-bg)", 100: "var(--cv-subtle)", 200: "var(--cv-line)",
          400: "var(--cv-muted)", 500: "var(--cv-muted)", 600: "var(--cv-muted)",
          900: "var(--cv-text)", 950: "var(--cv-text)",
        },
        blue: { 50: "var(--cv-selected)", 700: "var(--cv-primary)", 800: "var(--cv-hover)" },
        cyan: { 50: "var(--cv-selected)", 700: "var(--cv-primary)" },
        red: { 700: "var(--cv-error)" },
        emerald: { 700: "var(--cv-success)" },
      },
      borderRadius: { DEFAULT: "var(--cv-radius)", md: "var(--cv-radius)", lg: "var(--cv-panel)", xl: "var(--cv-popup)" },
      boxShadow: { card: "var(--cv-shadow)" },
      fontFamily: { sans: ["var(--cv-font)"], mono: ["var(--cv-mono)"] },
    },
  },
  plugins: [],
} satisfies Config;
