import { getAuthContext } from "../../../_shared/auth";
import { createUserSystemHandoffToken, getUserSystemHandoffAudienceForReturnTo, qtmHandoffState } from "../../../_shared/handoff";
import { ApiError, handleApi } from "../../../_shared/responses";
import { sanitizeReturnTo } from "../../../_shared/returnTo";
import type { Env } from "../../../_shared/types";

export const onRequestGet: PagesFunction<Env> = async ({ env, request }) =>
  handleApi(request, async () => {
    const requestUrl = new URL(request.url);
    const destinations = requestUrl.searchParams.getAll("returnTo");
    if (destinations.length !== 1) {
      throw new ApiError("VALIDATION_ERROR", "Supply exactly one handoff destination.", 400);
    }
    const state = qtmHandoffState(destinations[0]);
    const returnTo = state ? destinations[0] : sanitizeReturnTo(destinations[0], "/dashboard");
    const audience = getUserSystemHandoffAudienceForReturnTo(returnTo);
    const context = await getAuthContext(env, request);

    if (!context) {
      const handoffUrl = new URL("/api/auth/handoff/start", requestUrl.origin);
      handoffUrl.searchParams.set("returnTo", returnTo);

      const loginUrl = new URL("/login", requestUrl.origin);
      loginUrl.searchParams.set("returnTo", handoffUrl.toString());
      return Response.redirect(loginUrl.toString(), 302);
    }

    const destination = new URL(returnTo, requestUrl.origin);
    const token = await createUserSystemHandoffToken(env, context.user, audience, state, context.sessionId);

    destination.searchParams.set("token", token);
    destination.searchParams.set("provider", "chemvault-user");
    if (state) {
      return new Response(null, {
        status: 302,
        headers: { Location: destination.toString(), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
      });
    }
    return Response.redirect(destination.toString(), 302);
  });
