import { ChevronDown, LogOut, Menu, Search, UserRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import type { DraftState } from "../lib/useUnsavedChanges";
import { useAuth } from "../lib/auth";
import { UserAvatar } from "./UserAvatar";
import { ConfirmDialog } from "./Modal";
import { useToast } from "./Toast";
import { SuiteProducts, SuiteHelp } from "./Suite";

export function Topbar({ onMenu, onCommand, draft }: { draft: DraftState; onMenu: () => void; onCommand: () => void }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { notify } = useToast();
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [busy, setBusy] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => setMenuOpen(false), [pathname]);

  useEffect(() => {
    if (!menuOpen) return;
    const outside = (event: Event) => {
      if (!menu.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [menuOpen]);

  if (!user) return null;
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform;
  const shortcut = /Mac|iPhone|iPad|iPod/i.test(platform) ? "Cmd K" : "Ctrl K";

  async function handleLogout() {
    setBusy(true);
    try {
      await logout();
      notify({ title: "Signed out", tone: "info" });
      navigate("/login", { replace: true });
    } catch {
      setBusy(false);
      setConfirmLogout(false);
      notify({ title: "Could not sign out", description: "Check your connection and try again.", tone: "error" });
    }
  }

  return (
    <header className="cv-bar account-bar">
      <SuiteProducts />
      <div className="account-actions">
        <button className="icon-button account-menu-toggle" type="button" onClick={(event) => { event.currentTarget.focus(); onMenu(); }}
          aria-label="Open navigation" aria-haspopup="dialog"><Menu size={20} /></button>
        <button className="secondary-button command-button" type="button"
          onClick={(event) => { event.currentTarget.focus(); onCommand(); }} aria-haspopup="dialog"
          aria-label={`Find a page in User Center (${shortcut})`}>
          <Search size={16} /> Find a page <kbd>{shortcut}</kbd>
        </button>
        <SuiteHelp />
        <div className="profile-disclosure" ref={menu}>
          <button className="profile-trigger" ref={trigger} type="button" aria-label={`Account menu for ${user.name}`}
            aria-expanded={menuOpen} aria-controls={menuOpen ? "account-dropdown" : undefined}
            onClick={() => setMenuOpen(!menuOpen)}>
            <UserAvatar user={user} size="sm" />
            <span className="truncate">{user.name}</span>
            <ChevronDown size={16} />
          </button>
          {menuOpen && (
            <div className="account-dropdown" id="account-dropdown">
              <div>
                <strong>{user.name}</strong>
                <p>{user.email}</p>
                <p className="capitalize">{user.systemRole.replace(/_/g, " ")}</p>
              </div>
              <Link to="/settings/profile" onClick={() => setMenuOpen(false)}>
                <UserRound size={16} /> Profile settings
              </Link>
              <button type="button" disabled={draft.saving} onClick={() => {
                trigger.current?.focus();
                setMenuOpen(false);
                setConfirmLogout(true);
              }}>
                <LogOut size={16} /> Sign out
              </button>
            </div>
          )}
        </div>
      </div>
      <ConfirmDialog open={confirmLogout} title="Sign out of ChemVault?"
        description={draft.dirty ? "Signing out discards your unsaved changes and ends this session." : "This ends your session in this browser."} confirmLabel="Sign out" busy={busy}
        onCancel={() => setConfirmLogout(false)} onConfirm={() => void handleLogout()} />
    </header>
  );
}
