import type { UsageResponse } from "../lib/types";

export function UsageSummary({ usage }: { usage: UsageResponse }) {
  const { summary, limits } = usage;
  return (
    <dl className="usage-grid">
      <div>
        <dt>Extraction credits</dt>
        <dd>{summary.aiExtractionCreditsUsed.toLocaleString()} <span>of {limits.aiCredits.toLocaleString()}</span></dd>
      </div>
      <div>
        <dt>Storage recorded</dt>
        <dd>{summary.storageUsedMb.toLocaleString()} <span>MB this month</span></dd>
      </div>
      <div>
        <dt>API requests</dt>
        <dd>{summary.apiRequestsThisMonth.toLocaleString()} <span>of {limits.apiRequests.toLocaleString()}</span></dd>
      </div>
    </dl>
  );
}
