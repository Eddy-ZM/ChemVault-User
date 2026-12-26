import { FormEvent, useEffect, useMemo, useState } from "react";
import { KeyRound, MailPlus, RefreshCw, Search } from "lucide-react";
import { Link } from "react-router-dom";
import { serviceSearchText, ServiceCard } from "../components/ServiceCard";
import { ApiClientError, apiRequest } from "../lib/api";
import type { ConnectedService } from "../lib/types";
import { ButtonSpinner, EmptyState, LoadingBlock, StatusBadge } from "../components/UiPrimitives";
import { useToast } from "../components/Toast";
import { useAuth } from "../lib/auth";

export function ConnectedServices() {
  const { notify } = useToast();
  const { user } = useAuth();
  const [error, setError] = useState("");
  const [services, setServices] = useState<ConnectedService[]>([]);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [mailAddress, setMailAddress] = useState("");
  const [mailDisplayName, setMailDisplayName] = useState("");
  const [mailReason, setMailReason] = useState("");
  const [mailApplying, setMailApplying] = useState(false);
  const [mailApplicationSent, setMailApplicationSent] = useState("");

  const defaultMailAddress = useMemo(() => {
    if (!user?.email) return "";
    return `${user.email.split("@")[0].replace(/[^a-z0-9._-]/gi, ".").toLowerCase()}@chemvault.science`;
  }, [user?.email]);

  async function load(showToast = false) {
    try {
      setLoading(true);
      const body = await apiRequest<{ services: ConnectedService[] }>("/api/user/services");
      setServices(body.services);
      setError("");
      if (showToast) notify({ title: "Services refreshed", tone: "success" });
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Unable to load services. Try refreshing the list.");
      notify({ title: "Services failed to load", description: err instanceof ApiClientError ? err.message : "Try again later.", tone: "error" });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    setMailAddress(defaultMailAddress);
    setMailDisplayName(user?.name || "");
  }, [defaultMailAddress, user?.name]);

  async function applyForMailbox(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMailApplicationSent("");
    try {
      setMailApplying(true);
      const body = await apiRequest<{ ok: true; requestedMailAddress: string; sentTo: string }>("/api/user/mail-application", {
        method: "POST",
        body: JSON.stringify({
          requestedMailAddress: mailAddress,
          displayName: mailDisplayName,
          reason: mailReason,
        }),
      });
      setMailApplicationSent(`Request sent to ${body.sentTo} for ${body.requestedMailAddress}.`);
      setMailReason("");
      notify({ title: "Mailbox request sent", description: body.requestedMailAddress, tone: "success" });
    } catch (err) {
      const message = err instanceof ApiClientError ? err.message : "Mailbox request failed.";
      notify({ title: "Mailbox request failed", description: message, tone: "error" });
    } finally {
      setMailApplying(false);
    }
  }

  const filtered = services.filter((service) => {
    const matchQuery = !query || serviceSearchText(service).toLowerCase().includes(query.toLowerCase());
    const matchStatus = !status || service.status === status;
    return matchQuery && matchStatus;
  });

  return (
    <section className="page-section">
      <div className="section-heading">
        <div>
          <h1>Connected services</h1>
          <p className="mt-2 text-slate-600">Each service checks its own permissions when you open it.</p>
        </div>
        <button className="secondary-button" type="button" onClick={() => void load(true)} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>
      <div className="settings-panel">
        <div className="grid gap-3 md:grid-cols-[1fr_220px]">
          <label className="relative">
            <Search className="pointer-events-none absolute left-3 top-[38px] h-4 w-4 text-slate-400" />
            Search services
            <input className="pl-9" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Files, search, molecule…" />
          </label>
          <label>
            Status
            <select value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="">All</option>
              <option value="active">Connected</option>
              <option value="not_connected">Not connected</option>
              <option value="coming_soon">Coming soon</option>
            </select>
          </label>
        </div>
      </div>
      {error && <div role="alert" className="alert-error">{error}</div>}
      {loading && !services.length && <div className="services-loading"><LoadingBlock label="Loading services…" /></div>}
      <div className="service-grid">
        {filtered.map((service) => (
          <ServiceCard key={service.service} service={service} />
        ))}
      </div>
      {!loading && !error && !filtered.length ? <EmptyState title="No services found" description="Adjust search or status filters to find services." /> : null}
      <div className="settings-panel">
        <div className="flex items-start gap-3">
          <div className="icon-tile">
            <MailPlus className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold text-slate-950">ChemVault mailbox</h2>
            <p className="mt-1 text-sm text-slate-500">
              Bind an existing @chemvault.science address or request a mailbox for review by ChemVault IT.
            </p>
          </div>
        </div>
        {user?.mailAccount ? (
          <div className="external-identity-card">
            <div>
              <p className="font-semibold text-slate-950">{user.mailAccount.mailAddress}</p>
              <p className="mt-1 text-sm text-slate-500">
                Mailbox is already bound to this ChemVault main account. Mail behavior follows the assigned Mail role.
              </p>
              <p className="mt-1 text-xs text-slate-500">Mail role: {user.mailAccount.mailRole}</p>
            </div>
            <StatusBadge value={user.mailAccount.mailStatus} />
          </div>
        ) : (
          <form className="mt-4 grid gap-4" onSubmit={applyForMailbox}>
            {mailApplicationSent ? <div className="alert-success" role="status">{mailApplicationSent}</div> : null}
            <div className="form-grid">
              <label>
                Requested mailbox
                <input
                  value={mailAddress}
                  onChange={(event) => setMailAddress(event.target.value)}
                  placeholder={defaultMailAddress || "name@chemvault.science"}
                  required
                />
              </label>
              <label>
                Mail display name
                <input value={mailDisplayName} onChange={(event) => setMailDisplayName(event.target.value)} placeholder={user?.name || "Display name"} />
              </label>
            </div>
            <label>
              Reason for request
              <textarea
                value={mailReason}
                onChange={(event) => setMailReason(event.target.value)}
                placeholder="Describe the project, team, or ChemVault service that needs this mailbox."
                rows={4}
                required
              />
            </label>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="inline-help">Requests are emailed to it.apply@chemvault.science for manual review.</p>
              <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
                <Link className="secondary-button" to={`/onboarding/mail?returnTo=${encodeURIComponent("/services")}&provider=${encodeURIComponent(user?.source || "account")}`}>
                  <KeyRound className="h-4 w-4" />
                  Bind existing mailbox
                </Link>
                <button className="primary-button" type="submit" disabled={mailApplying}>
                  {mailApplying ? <ButtonSpinner label="Sending request..." /> : "Request mailbox"}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
