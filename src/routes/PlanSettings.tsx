import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { requestUsage } from "../lib/accountRequest";
import { useAuth } from "../lib/auth";
import type { UsageResponse } from "../lib/types";
import { UsageSummary } from "../components/UsageSummary";
import { LoadingBlock } from "../components/UiPrimitives";

export function PlanSettings() {
  const { user } = useAuth();
  const [usage, setUsage] = useState<UsageResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    setFailed(false);
    try {
      setUsage(await requestUsage());
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  return (
    <section className="page-section">
      <div className="section-heading">
        <h1>Plan and usage</h1>
        <button className="secondary-button" type="button" disabled={loading} onClick={() => void load()}>
          <RefreshCw size={16} /> Refresh
        </button>
      </div>
      <section className="account-sheet plan-usage">
        <div>
          <p className="label">Account role</p>
          <h2 className="capitalize">{user?.role}</h2>
        </div>
        {failed && <p role="alert" className="alert-error">Usage could not be refreshed. {usage && "Previous figures are still shown. "}Check your connection and try again.</p>}
        {loading && !usage && <LoadingBlock label="Checking recorded usage…" />}
        {usage && <UsageSummary usage={usage} />}
        <p className="text-slate-600">
          Totals cover activity recorded since the start of the month (UTC). Files checks its own upload limits.
          Workspaces saved in this browser stay on this device.
        </p>
        <p className="text-slate-600">
          Beta access is reviewed individually. Public checkout is closed.{" "}
          <a className="back-link" href="https://chemvault.science/pages/pricing">About beta access and plans</a>
        </p>
      </section>
    </section>
  );
}
