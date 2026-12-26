import { History, KeyRound, Mail, Shield, UsersRound } from "lucide-react";

export const adminLinks = [
  { to: "/admin", label: "Admin overview", icon: Shield, keywords: "stats dashboard console pending review" },
  { to: "/admin/users", label: "Users", icon: UsersRound, keywords: "management roles status individual permissions services pages" },
  { to: "/admin/permissions", label: "Permission definitions", icon: KeyRound, keywords: "global permission center policies catalog" },
  { to: "/admin/mail", label: "Mail", icon: Mail, keywords: "accounts mailboxes alias quota" },
  { to: "/admin/audit", label: "Audit history", icon: History, keywords: "audit events actor target role changes logs" },
];
