import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Edit3, Plus, Search } from "lucide-react";
import { Link } from "react-router-dom";
import { useUnsavedChanges } from "../lib/useUnsavedChanges";
import { ApiClientError, apiRequest } from "../lib/api";
import { getCategoryDisplay, getPermissionDisplay, permissionSearchText, sortPermissionCategories } from "../lib/permissionDisplay";
import type { PermissionDefinition } from "../lib/types";
import { Modal } from "../components/Modal";
import { ButtonSpinner, EmptyState, LoadingBlock } from "../components/UiPrimitives";
import { useToast } from "../components/Toast";

export function PermissionCenter() {
  const { notify } = useToast();
  const [permissions, setPermissions] = useState<PermissionDefinition[]>([]);
  const [query, setQuery] = useState("");
  const [form, setForm] = useState({ key: "", name: "", category: "custom", description: "" });
  const [activeCategory, setActiveCategory] = useState("all");
  const [editingPermission, setEditingPermission] = useState<PermissionDefinition | null>(null);
  const [editingDescription, setEditingDescription] = useState("");
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [savingPermissionId, setSavingPermissionId] = useState("");
  const [error, setError] = useState("");

  const [canEdit, setCanEdit] = useState(false);
  const [formError, setFormError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const busy = creating || !!savingPermissionId;
  const inFlight = useRef(false);
  const edited = editingPermission && (editingPermission.description ?? "") !== editingDescription;
  useUnsavedChanges(!!edited || (createOpen && !!(form.name || form.key || form.description || form.category !== "custom")), busy);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    apiRequest<{ permissions: PermissionDefinition[]; canEdit: boolean }>("/api/admin/permissions", { signal: controller.signal })
      .then((body) => {
        if (controller.signal.aborted) return;
        if (!Array.isArray(body?.permissions)) throw new Error("Invalid permission catalog");
        setPermissions(body.permissions);
        setCanEdit(body.canEdit === true);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err instanceof ApiClientError ? err.message : "Permissions failed to load.");
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [attempt]);

  const grouped = useMemo(() => {
    const result = new Map<string, PermissionDefinition[]>();
    const needle = query.trim().toLowerCase();
    for (const permission of permissions) {
      if (needle && !permissionSearchText(permission).toLowerCase().includes(needle)) continue;
      if (activeCategory !== "all" && permission.category !== activeCategory) continue;
      const list = result.get(permission.category) || [];
      list.push(permission);
      result.set(permission.category, list);
    }
    return [...result.entries()].sort(sortPermissionCategories);
  }, [activeCategory, permissions, query]);

  const categories = useMemo(() => ["all", ...Array.from(new Set(permissions.map((permission) => permission.category))).sort()], [permissions]);

  async function createPermission(event: FormEvent) {
    event.preventDefault();
    if (!canEdit || inFlight.current) return;
    inFlight.current = true;
    setFormError("");
    setCreating(true);
    try {
      const body = await apiRequest<{ permission: PermissionDefinition }>("/api/admin/permissions", {
        method: "POST",
        body: JSON.stringify(form),
      });
      const saved = body?.permission;
      if (!saved?.id || saved.key !== form.key.trim() || saved.name !== form.name.trim() ||
          saved.category !== form.category.trim() || (saved.description || "") !== form.description.trim()) {
        throw new Error("Unconfirmed definition");
      }
      setPermissions((current) => [...current.filter((item) => item.key !== saved.key), saved].sort((a, b) => a.key.localeCompare(b.key)));
      setActiveCategory(body.permission.category);
      setQuery("");
      setForm({ key: "", name: "", category: "custom", description: "" });
      setCreateOpen(false);
      notify({ title: "Permission created", description: body.permission.key, tone: "success" });
    } catch (err) {
      const message = err instanceof ApiClientError ? err.message : "Could not verify creation. Check the catalog for this key before trying again.";
      setFormError(message);
    } finally {
      setCreating(false);
      inFlight.current = false;
    }
  }

  function closeCreate() {
    if (busy) return;
    setCreateOpen(false);
    setFormError("");
    setForm({ key: "", name: "", category: "custom", description: "" });
  }

  function openDescriptionEditor(permission: PermissionDefinition) {
    setEditingPermission(permission);
    setEditingDescription(permission.description || "");
    setConflict(false);
    setFormError("");
  }

  async function saveDescription(event: FormEvent) {
    event.preventDefault();
    if (!editingPermission || !canEdit || inFlight.current || !edited) return;
    inFlight.current = true;
    setSavingPermissionId(editingPermission.id);
    setFormError("");
    try {
      if (conflict) {
        const response = await apiRequest<{ permissions: PermissionDefinition[]; canEdit: boolean }>("/api/admin/permissions");
        const latest = response.permissions.find((permission) => permission.id === editingPermission.id);
        if (!latest || latest.key !== editingPermission.key || !response.canEdit) throw new Error("Permission unavailable");
        setEditingPermission(latest);
        setPermissions(response.permissions);
        setConflict(false);
        return;
      }
      const { permission } = await apiRequest<{ permission: PermissionDefinition }>(
        "/api/admin/permissions/" + encodeURIComponent(editingPermission.id), {
          method: "PATCH", body: JSON.stringify({ description: editingDescription, expectedDescription: editingPermission.description }),
        });
      if (permission?.id !== editingPermission.id || permission.key !== editingPermission.key || (permission.description ?? "") !== editingDescription.trim()) throw new Error("Unconfirmed edit");
      setPermissions((current) => current.map((item) => item.id === permission.id ? permission : item));
      notify({ title: "Permission updated", description: permission.key, tone: "success" });
      setEditingPermission(null);
      setEditingDescription("");
    } catch (err) {
      setFormError(err instanceof ApiClientError ? err.message : "Could not verify the save. Review the current description before retrying.");
      setConflict(!(err instanceof ApiClientError) || err.status === 409);
    } finally {
      setSavingPermissionId("");
      inFlight.current = false;
    }
  }

  return (
    <section className="page-section admin-definitions">
      <div className="admin-section-title">
        <div>
          <h1>Permission definitions</h1>
          <p>Edit descriptions in the global catalog. To change individual access, <Link className="admin-link" to="/admin/users">choose a user</Link>.</p>
        </div>
        <button className="primary-button" type="button" disabled={!canEdit || loading} onClick={() => { setFormError(""); setCreateOpen(true); }}>
          <Plus size={16} />Create permission
        </button>
      </div>
      {error ? <div className="admin-notice danger" role="alert">{error}
        <button className="secondary-button" type="button" onClick={() => setAttempt(attempt + 1)}>Retry</button>
      </div> : loading ? <LoadingBlock label="Loading permissions…" /> : <>
        <div className="admin-panel access-controls">
          <div className="access-find">
            <label className="admin-search">
              <Search size={16} />
              <input type="search" value={query} aria-label="Search permission definitions" onChange={(event) => setQuery(event.target.value)}
                placeholder="Search by name, key or action" />
            </label>
            <select aria-label="Definition category" value={activeCategory} onChange={(event) => setActiveCategory(event.target.value)}>
              {categories.map((category) => <option value={category} key={category}>{category === "all" ? "All categories" : getCategoryDisplay(category).label}</option>)}
            </select>
            <span role="status">{grouped.reduce((total, [, items]) => total + items.length, 0)} of {permissions.length} definitions</span>
            {(query || activeCategory !== "all") && <button className="admin-link" type="button" onClick={() => { setQuery(""); setActiveCategory("all"); }}>Clear filters</button>}
          </div>
        </div>
        {!canEdit && <p className="admin-notice">You have read-only access to these definitions.</p>}
        {grouped.map(([category, items]) => (
          <div key={category} className="admin-panel">
            <div className="admin-section-title">
              <div><h2>{getCategoryDisplay(category).label} ({items.length})</h2><p>{getCategoryDisplay(category).description}</p></div>
            </div>
            {items.map((permission) => {
              const display = getPermissionDisplay(permission);
              return (
                <div key={permission.id} className="definition-row">
                  <div className="access-name"><strong>{display.title}</strong><code>{permission.key}</code></div>
                  <p>{display.summary}</p>
                  {canEdit && <button className="secondary-button" type="button" onClick={() => openDescriptionEditor(permission)}>
                    <Edit3 size={14} />Edit description
                  </button>}
                </div>
              );
            })}
          </div>
        ))}
        {!grouped.length && <EmptyState title="No permissions found" description="Change the search or clear the filters." />}
      </>}
      <Modal
        open={createOpen}
        title="Create permission"
        description="Add a custom permission key that can be granted to users later."
        onClose={closeCreate}
        footer={
          <>
            <button className="secondary-button" type="button" onClick={closeCreate} disabled={creating}>Cancel</button>
            <button className="primary-button" type="submit" form="create-permission-form" disabled={creating}>
              {creating ? <ButtonSpinner label="Creating..." /> : "Create permission"}
            </button>
          </>
        }
      >
        <form id="create-permission-form" className="grid gap-4" onSubmit={createPermission}>
          {formError && <p role="alert" className="alert-error">{formError}</p>}
          <div className="form-grid">
            <label>
              Permission key
              <input maxLength={161} disabled={creating} value={form.key} onChange={(event) => setForm({ ...form, key: event.target.value })} placeholder="custom:thing:read" required />
            </label>
            <label>
              Display name
              <input maxLength={180} disabled={creating} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="Display name" required />
            </label>
          </div>
          <label>
            Category
            <input maxLength={80} disabled={creating} value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })} placeholder="custom" required />
          </label>
          <label>
            Description
            <textarea maxLength={500} disabled={creating} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} rows={4} />
          </label>
        </form>
      </Modal>
      <Modal
        open={Boolean(editingPermission)}
        title={editingPermission ? `Edit ${getPermissionDisplay(editingPermission).title}` : "Edit permission"}
        description="Update the administrator-facing explanation shown in permission screens."
        onClose={() => { if (!busy) setEditingPermission(null); }}
        footer={
          <>
            <button className="secondary-button" type="button" onClick={() => setEditingPermission(null)} disabled={Boolean(savingPermissionId)}>
              Cancel
            </button>
            <button className="primary-button" type="submit" form="edit-permission-description-form" disabled={busy || !edited}>
              {savingPermissionId ? <ButtonSpinner label="Saving..." /> : conflict ? "Review latest description" : "Save description"}
            </button>
          </>
        }
      >
        <form id="edit-permission-description-form" className="grid gap-4" onSubmit={saveDescription}>
          {formError && <p role="alert" className="alert-error">{formError}</p>}
          {editingPermission ? (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <p className="text-sm font-semibold text-slate-950">{getPermissionDisplay(editingPermission).title}</p>
              <p className="mt-1 text-xs text-slate-500">{editingPermission.key}</p>
              <p className="mt-2 text-sm text-slate-700">Current description · {editingPermission.description || "No description"}</p>
            </div>
          ) : null}
          <label>
            Description
            <textarea maxLength={500} disabled={busy} value={editingDescription} onChange={(event) => setEditingDescription(event.target.value)} rows={5} />
          </label>
        </form>
      </Modal>
    </section>
  );
}
