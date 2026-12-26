import { corsHeaders } from "../_shared/cors";
import type { Env } from "../_shared/types";

export const onRequest: PagesFunction<Env> = async ({ request, next }) => {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }

  const response = await next();
  const headers = new Headers(response.headers);
  // Session data and redirects must not be reused after an account change.
  const restrictions = (headers.get("Cache-Control") ?? "")
    .split(",")
    .map((directive) => directive.trim())
    .filter((directive) => /^(?:no-cache|no-transform|must-revalidate|proxy-revalidate|(?:max-age|s-maxage)\s*=\s*0)$/i.test(directive));
  headers.set("Cache-Control", ["private", "no-store", ...restrictions].join(", "));
  corsHeaders(request).forEach((value, key) => headers.set(key, value));

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};
