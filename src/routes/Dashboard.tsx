import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { ServiceCard } from "../components/ServiceCard";
import { UsageSummary } from "../components/UsageSummary";
import { UserAvatar } from "../components/UserAvatar";
import { ApiClientError, apiRequest } from "../lib/api";
import { requestUsage } from "../lib/accountRequest";
import { useAuth } from "../lib/auth";
import type { ConnectedService, UsageResponse } from "../lib/types";
import { EmptyState, LoadingBlock } from "../components/UiPrimitives";
import { useToast } from "../components/Toast";

export function Dashboard() {
  const { notify } = useToast();
  const { user } = useAuth();
  const [usage, setUsage] = useState<UsageResponse | null>(null);
  const [services, setServices] = useState<ConnectedService[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function load(showToast = false) {
    try {
      setLoading(true);
      const [usageBody, serviceBody] = await Promise.all([
        requestUsage(),
        apiRequest<{ services: ConnectedService[] }>("/api/user/services"),
      ]);
      setUsage(usageBody);
      setServices(serviceBody.services);
      setError("");
      if (showToast) notify({ title: "Account refreshed", tone: "success" });
    } catch (err) {
      const message = err instanceof ApiClientError ? err.message : "Account details could not be loaded.";
      setError(message);
      notify({ title: "Account details could not be loaded", description: message, tone: "error" });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  if (!user) return null;

  const joined = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(user.createdAt));

  return (
    <section className="page-section">
      <div className="section-heading">
        <h1>Account overview</h1>
        <button className="secondary-button" type="button" onClick={() => void load(true)} disabled={loading}>
          <RefreshCw size={16} className={loading ? "animate-spin" : ""} /> Refresh
        </button>
      </div>
      <section className="account-sheet">
        <div className="profile-summary">
          <UserAvatar user={user} size="lg" />
          <div>
            <h2>{user.name}</h2>
            <p>{user.email}</p>
          </div>
          <Link className="secondary-button" to="/settings/profile">Edit profile</Link>
        </div>
        <dl className="profile-facts">
          <div><dt>Account role</dt><dd className="capitalize">{user.role}</dd></div>
          <div><dt>Institution</dt><dd>{user.institution || "Not set"}</dd></div>
          <div><dt>Field of interest</dt><dd>{user.fieldOfInterest || "Not set"}</dd></div>
          <div><dt>Joined</dt><dd>{joined}</dd></div>
        </dl>
      </section>
      {error && <div className="alert-error" role="alert">{error}</div>}
      {loading && !usage && <div className="services-loading"><LoadingBlock label="Loading usage and services…" /></div>}
      {usage && (
        <section className="account-sheet">
          <div className="section-heading">
            <h2>Usage this month</h2>
            <Link className="back-link mb-0" to="/settings/plan">Plan and usage</Link>
          </div>
          <UsageSummary usage={usage} />
        </section>
      )}
      {services.length > 0 && (
        <section className="grid gap-3">
          <div className="section-heading">
            <h2>Connected services</h2>
            <Link className="back-link mb-0" to="/services">Services and mail</Link>
          </div>
          <p className="text-slate-600">Each service checks its own permissions when you open it.</p>
          <div className="service-grid">
            {services.map((service) => <ServiceCard key={service.service} service={service} />)}
          </div>
        </section>
      )}
      {!loading && !error && !services.length && (
        <EmptyState title="No connected services" description="Services will appear here when they are added to your account." />
      )}
    </section>
  );
}
