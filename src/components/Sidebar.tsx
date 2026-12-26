import { hasConsoleRole } from "../../functions/_shared/accessPolicy";
import { Search, BookOpen, CreditCard, LayoutDashboard, LockKeyhole, Network, UserRound } from "lucide-react";
import { adminLinks } from "../lib/adminLinks";
import { Link, NavLink, useLocation } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { Modal } from "./Modal";

const navItems = [
  { to: "/dashboard", label: "Overview", icon: LayoutDashboard },
  { to: "/settings/profile", label: "Profile", icon: UserRound },
  { to: "/settings/security", label: "Security", icon: LockKeyhole },
  { to: "/settings/plan", label: "Plan and usage", icon: CreditCard },
  { to: "/services", label: "Connected services", icon: Network },
] as const;

export function Sidebar({ open, onClose, onCommand }: {
  open: boolean;
  onClose: () => void;
  onCommand: () => void;
}) {
  const { user } = useAuth();
  const { pathname, state } = useLocation();
  const isAdmin = hasConsoleRole(user?.role, user?.systemRole);

  const item = ({ to, label, icon: Icon }: (typeof adminLinks)[number] | (typeof navItems)[number]) => (
    to === "/admin/mail" && pathname === "/admin/mail-sync" ?
    <Link key={to} to={to} onClick={onClose} className="nav-item" aria-current="page"><Icon size={17} /> {label}</Link> :
    <NavLink key={to} end={to === "/admin"} to={to} state={to === "/admin/users" ? { userListKey: state?.userListKey } : undefined} onClick={onClose} className="nav-item">
      <Icon size={17} /> {label}
    </NavLink>
  );

  const navigation = (
    <nav className="account-navigation" aria-label="Account settings">
      <p className="label">My account</p>
      {navItems.map(item)}
      {isAdmin && <><p className="label">Administration</p>{adminLinks.map(item)}</>}
      <a className="nav-item" href="https://docs.chemvault.science/manual/user-center/"
        data-cv-link="docs" data-cv-path="/manual/user-center/">
        <BookOpen size={17} /> User guide
      </a>
    </nav>
  );

  return (
    <>
      <aside className="sidebar">{navigation}</aside>
      <Modal open={open} title="Account navigation" size="sm" onClose={onClose}>
        <button className="secondary-button w-full" type="button" onClick={() => { onClose(); onCommand(); }}>
          <Search size={16} /> Find a page
        </button>
        {navigation}
      </Modal>
    </>
  );
}
