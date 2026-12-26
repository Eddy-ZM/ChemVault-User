import { requireUser } from "../../_shared/auth";
import { canAccessService, loadAccessSnapshot } from "../../_shared/permissions";
import { handleApi, jsonResponse } from "../../_shared/responses";
import type { Env } from "../../_shared/types";

const serviceCatalog = [
  {
    service: "search",
    name: "ChemVault Search",
    description: "Search research-ready chemistry records and indexed project knowledge.",
  },
  {
    service: "lab",
    name: "ChemVault Lab",
    description: "Analyze laboratory files and review structured results.",
  },
  {
    service: "files",
    name: "ChemVault Files",
    description: "Store and organize user files, datasets, and extraction outputs.",
  },
  {
    service: "molecule",
    name: "ChemVault Molecule",
    description: "Manage molecule views, identifiers, and future molecular workflows.",
  },
  {
    service: "notif",
    name: "ChemVault Notif",
    description: "Receive workflow notifications and system updates across ChemVault.",
  },
] as const;

export const onRequestGet: PagesFunction<Env> = async ({ env, request }) =>
  handleApi(request, async () => {
    const { user } = await requireUser(env, request);
    const [rows, snapshot] = await Promise.all([
      env.DB.prepare(`SELECT service, status, created_at FROM connected_services WHERE user_id = ?`)
        .bind(user.id)
        .all<{ service: string; status: string; created_at: string }>(),
      loadAccessSnapshot(env.DB, user),
    ]);

    const statusByService = new Map((rows.results || []).map((row) => [row.service, row]));
    // Older accounts stored the Lab card's status under its previous key.
    const legacyLab = statusByService.get("extract");
    if (legacyLab && !statusByService.has("lab")) statusByService.set("lab", legacyLab);
    const services = serviceCatalog.map((entry) => ({
      ...entry,
      status: statusByService.get(entry.service)?.status || (entry.service === "molecule" ? "coming_soon" : "active"),
      connectedAt: statusByService.get(entry.service)?.created_at || null,
    }));

    const workspace = canAccessService(user, snapshot, "qtm").allowed ? [{
      service: "qtm", name: "QTM Workspace", status: "active", connectedAt: null,
      description: "Open your private quantum chemistry workspace. Work files expire after five days.",
    }] : [];
    return jsonResponse(request, { services: [...services, ...workspace] }, { headers: { "Cache-Control": "no-store" } });
  });
