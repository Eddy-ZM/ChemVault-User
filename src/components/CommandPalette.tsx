import { hasConsoleRole } from "../../functions/_shared/accessPolicy";
import { useEffect, useMemo, useState } from "react";
import { CreditCard, LayoutDashboard, LockKeyhole, Mail, Network, Search, UserRound } from "lucide-react";
import { adminLinks } from "../lib/adminLinks";
import { useLocation, useNavigate } from "react-router-dom";
import { Modal } from "./Modal";
import { useAuth } from "../lib/auth";

const baseCommands = [
  { label: "Account overview", path: "/dashboard", icon: LayoutDashboard, keywords: "dashboard home usage services" },
  { label: "Profile settings", path: "/settings/profile", icon: UserRound, keywords: "name avatar institution bio" },
  { label: "Security settings", path: "/settings/security", icon: LockKeyhole, keywords: "password devices delete account" },
  { label: "Plan and usage", path: "/settings/plan", icon: CreditCard, keywords: "limits storage credits" },
  { label: "Connected services", path: "/services", icon: Network, keywords: "access product extract files molecule notif" },
];

const adminCommands = [
  ...adminLinks.map(({ to, ...item }) => ({ ...item, path: to })),
  { label: "Mail sync", path: "/admin/mail-sync", icon: Mail, keywords: "manual import mail system" },
];

export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { state } = useLocation();
  const [query, setQuery] = useState("");
  const isAdmin = hasConsoleRole(user?.role, user?.systemRole);
  const commands = isAdmin ? [...baseCommands, ...adminCommands] : baseCommands;

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return commands;
    return commands.filter((command) => `${command.label} ${command.keywords}`.toLowerCase().includes(needle));
  }, [commands, query]);

  function select(path: string) {
    navigate(path, { state: path === "/admin/users" ? { userListKey: state?.userListKey } : undefined });
    onOpenChange(false);
  }

  return (
    <Modal open={open} title="Find a page" description={isAdmin ? "Search User Center pages and admin tools." : "Search your User Center pages."} onClose={() => onOpenChange(false)} size="md">
      <label className="relative">
        <Search className="pointer-events-none absolute left-3 top-[38px] h-4 w-4 text-slate-400" />
        Search
        <input className="pl-9" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Profile, security, services…" aria-label="Search account pages" />
      </label>
      <div className="mt-4 grid gap-2">
        {filtered.map((command) => (
          <button
            key={command.path}
            className="flex items-center gap-3 rounded-lg border border-slate-200 bg-white p-3 text-left transition hover:border-cyan-200 hover:bg-cyan-50"
            type="button"
            onClick={() => select(command.path)}
          >
            <span className="icon-tile h-9 w-9">
              <command.icon className="h-4 w-4" />
            </span>
            <span>
              <span className="block text-sm font-semibold text-slate-950">{command.label}</span>
              <span className="block text-xs text-slate-500">{command.path}</span>
            </span>
          </button>
        ))}
        {!filtered.length ? <p role="status" className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-500">No pages match your search.</p> : null}
      </div>
    </Modal>
  );
}
