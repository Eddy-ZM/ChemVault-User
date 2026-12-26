import { ArrowUpRight } from "lucide-react";
import type { ConnectedService } from "../lib/types";

const services: Record<string, { title: string; description: string; site?: string; href?: string; path?: string }> = {
  qtm: {
    title: "QTM Workspace", description: "Open your private quantum chemistry workspace. Work files expire after five days.",
    href: "https://qtm.ziwenmu.com/",
  },
  search: {
    title: "Knowledge library", description: "Browse chemistry topics and look up molecules.",
    site: "main", href: "https://chemvault.science/knowledge", path: "/knowledge",
  },
  extract: {
    title: "Lab (formerly Extract)", description: "Extraction tools have moved to Lab. Access is checked when you open it.",
    site: "lab", href: "https://lab.chemvault.science/",
  },
  files: {
    title: "Files", description: "Browse your research files and shared materials.",
    site: "files", href: "https://file.chemvault.science/",
  },
  molecule: {
    title: "ChemVault Molecule", description: "This account service is separate from the public molecular workbench.",
  },
  notif: {
    title: "Notifications", description: "Manage delivery of ChemVault updates.",
    site: "notify", href: "https://notify.chemvault.science/",
  },
  docs: {
    title: "Docs", description: "Read the product guides and reference material.",
    site: "docs", href: "https://docs.chemvault.science/",
  },
};

export function serviceSearchText(service: ConnectedService) {
  const details = services[service.service];
  return [service.name, service.service, service.description, details?.title, details?.description].join(" ");
}

function statusMeta(status: string) {
  if (status === "active") return { label: "Connected", className: "status-active" };
  if (status === "coming_soon") return { label: "Coming soon", className: "status-soon" };
  return { label: "Not connected", className: "status-idle" };
}

export function ServiceCard({ service }: { service: ConnectedService }) {
  const status = statusMeta(service.status);
  const details = services[service.service];
  const title = details?.title || service.name;
  return (
    <article className="service-row">
      <div>
        <h3>{title}</h3>
        <p>{details?.description || service.description}</p>
      </div>
      <span className={`status-pill ${status.className}`}>{status.label}</span>
      {service.status === "active" && details?.href && (
        <a href={details.href} data-cv-link={details.site} data-cv-path={details.path} aria-label={`Open ${title}`}>
          Open <ArrowUpRight size={16} />
        </a>
      )}
    </article>
  );
}
