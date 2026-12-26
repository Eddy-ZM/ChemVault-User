import { qtmPermission } from "./accessPolicy";
import { qtmSessionTag } from "./handoff";
import { evaluatePermission, loadAccessSnapshot } from "./permissions";
import type { Env, UserRow } from "./types";

export async function qtmAccessActive(env: Env, user: UserRow, tag: string) {
  if (!evaluatePermission(user, await loadAccessSnapshot(env.DB, user), qtmPermission).allowed) return false;
  const rows = await env.DB.prepare("SELECT id FROM sessions WHERE user_id = ? AND expires_at > ?")
    .bind(user.id, new Date().toISOString()).all<{ id: string }>();
  const tags = await Promise.all((rows.results || []).map(({ id }) => qtmSessionTag(env, id)));
  return tags.includes(tag);
}
