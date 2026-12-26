import { useRef, useState } from "react";
import { Braces, CircleOff, FileCheck2 } from "lucide-react";
import { parseReferenceImport, type MailReference } from "../../functions/_shared/adminMailValidation";
import { AdminMailHeader, MailAddress, MailLoadError } from "../components/AdminMailHeader";
import { Modal } from "../components/Modal";
import { useToast } from "../components/Toast";
import { ButtonSpinner, LoadingBlock } from "../components/UiPrimitives";
import { formatUtc } from "../lib/adminAudit";
import { apiRequest } from "../lib/api";
import { mailRequestError, useAdminMailQuery } from "../lib/useAdminMailQuery";
import { useUnsavedChanges } from "../lib/useUnsavedChanges";

const endpoint = "/api/admin/mail-sync/manual";
const example = JSON.stringify({
  adminUsers: [{ email: "admin@example.org", name: "Example admin" }],
  superUsers: [{ email: "super@example.org" }],
}, null, 2);

interface ImportSummary {
  id: string;
  source: string;
  createdAt: string;
  created: number | null;
  updated: number | null;
  skipped: number | null;
  admins: number | null;
  supers: number | null;
}

interface Preview {
  rows: MailReference[];
  expectedLastRunId: string | null;
}

function readDraft(text: string): unknown {
  if (!text.trim()) throw new Error("Paste at least one Mail reference before continuing.");
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Invalid JSON. Check the quotes, brackets and commas.");
  }
}

function LastImport({ run }: { run: ImportSummary | null }) {
  if (!run) return <p>No manual import has been recorded.</p>;
  return (
    <div className="mail-run">
      <dl>
        <div><dt>Last recorded</dt><dd>{formatUtc(run.createdAt)}</dd></div>
        <div><dt>Source</dt><dd>{run.source === "mail_system_manual" ? "Manual JSON import" : "Unknown"}</dd></div>
        <div><dt>Scope</dt><dd>{run.admins == null || run.supers == null
          ? "Mail administration references" : `${run.admins} admin · ${run.supers} super admin`}</dd></div>
      </dl>
      <dl className="mail-result" aria-label="Recorded import result">
        <div><dt>Created</dt><dd>{run.created ?? "Unknown"}</dd></div>
        <div><dt>Updated</dt><dd>{run.updated ?? "Unknown"}</dd></div>
        <div><dt>Skipped</dt><dd>{run.skipped ?? "Unknown"}</dd></div>
      </dl>
    </div>
  );
}

export function MailSync() {
  const { notify } = useToast();
  const { data, loading, error, reload } = useAdminMailQuery<{ lastRun: ImportSummary | null; canEdit?: boolean }>(endpoint, "lastRun");
  const [text, setText] = useState("");
  const [problem, setProblem] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const runHeading = useRef<HTMLHeadingElement>(null);
  useUnsavedChanges(!!text.trim(), busy);

  function prepare(formatOnly: boolean) {
    setProblem("");
    try {
      const draft = readDraft(text);
      if (formatOnly) {
        setText(JSON.stringify(draft, null, 2));
        return;
      }
      if (!data || loading || data.canEdit === false) return;
      const rows = parseReferenceImport(draft);
      setPreview({ rows, expectedLastRunId: data.lastRun?.id ?? null });
    } catch (err) {
      setProblem((err as Error).message);
    }
  }

  async function importRecords() {
    if (!preview || !data || data.canEdit === false || loading || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const records = (role: MailReference["mailRole"]) => preview.rows
      .filter((row) => row.mailRole === role)
      .map(({ email, name }) => ({ email, name }));
    try {
      const result = await apiRequest<ImportSummary>(endpoint, {
        method: "POST",
        body: JSON.stringify({
          adminUsers: records("admin"), superUsers: records("super"), expectedLastRunId: preview.expectedLastRunId,
        }),
      });
      const counts = [result?.created, result?.updated, result?.skipped];
      if (counts.some((n) => n == null || !Number.isSafeInteger(n) || n < 0)
        || counts.reduce<number>((total, n) => total + (n ?? 0), 0) !== preview.rows.length) {
        throw new Error("Incomplete import result");
      }
      setText("");
      requestAnimationFrame(() => runHeading.current?.focus());
      notify({
        title: "Mail references imported", tone: "success",
        description: `${result.created} created, ${result.updated} updated, ${result.skipped} unchanged.`,
      });
    } catch (err) {
      setProblem(mailRequestError(err, "Import could not be confirmed. Check the last run and preview your draft again."));
    } finally {
      inFlight.current = false;
      setPreview(null);
      setBusy(false);
      reload();
    }
  }

  return (
    <section className="page-section mail-admin">
      <AdminMailHeader />
      <section className="settings-panel" aria-labelledby="mail-run-title">
        <h2 id="mail-run-title" ref={runHeading} tabIndex={-1}>Last manual import</h2>
        {error ? <MailLoadError error={error} retry={reload} />
          : loading || !data ? <LoadingBlock label="Checking the last manual import…" />
          : <LastImport run={data.lastRun} />}
        <div className="mail-availability">
          <CircleOff size={16} aria-hidden /><strong>Automatic sync unavailable</strong>
          <span>External Mail imports are not connected.</span>
        </div>
      </section>
      <details className="settings-panel mail-advanced">
        <summary>Advanced · Manual JSON import</summary>
        <div className="mail-import">
          <p>Import Mail admin and super admin references for audit. ChemVault Mail controls sending, receiving and sign-in. User Center administrator roles stay unchanged.</p>
          <details className="mail-example">
            <summary>Show read-only JSON example</summary>
            <pre>{example}</pre>
          </details>
          <label>Mail reference JSON
            <textarea rows={8} spellCheck={false} autoComplete="off" value={text} disabled={busy || data?.canEdit === false}
              placeholder="Paste adminUsers or superUsers here" aria-describedby="mail-import-help"
              onChange={(e) => { setText(e.target.value); setProblem(""); }} />
          </label>
          <p id="mail-import-help" className="inline-help">
            Each record needs an email and may include a name. Use one role per address. A missing name defaults to the email.
          </p>
          {data?.canEdit === false && <p className="alert-info">Your access to these records is read only.</p>}
          {problem && <div role="alert" className="alert-error">{problem}</div>}
          <div className="mail-tools">
            <button type="button" className="secondary-button" disabled={busy || !text.trim()} onClick={() => prepare(true)}>
              <Braces size={16} aria-hidden />Format JSON
            </button>
            <button type="button" className="secondary-button" disabled={busy || !text}
              onClick={() => { setText(""); setProblem(""); }}>Clear draft</button>
            <button type="button" className="primary-button" disabled={busy || !data || data.canEdit === false || !text.trim() || loading}
              onClick={() => prepare(false)}><FileCheck2 size={16} aria-hidden />Preview import</button>
          </div>
        </div>
      </details>
      <Modal open={!!preview} title="Review reference import" onClose={() => { if (!inFlight.current) setPreview(null); }}
        footer={
          <>
            <button type="button" className="secondary-button" disabled={busy} onClick={() => setPreview(null)}>Cancel</button>
            <button type="button" className="primary-button" disabled={busy} onClick={() => void importRecords()}>
              {busy ? <ButtonSpinner label="Importing…" /> : "Confirm import"}
            </button>
          </>
        }>
        {preview && (
          <div className="mail-import">
            <strong>{preview.rows.length} reference {preview.rows.length === 1 ? "record" : "records"} validated</strong>
            <p>Each address will be added or its recorded name and role replaced. Other addresses stay unchanged. This grants no sign-in or administrator access.</p>
            <ul className="mail-import-list">
              {preview.rows.map((row) => (
                <li key={row.email}>
                  <div><strong><MailAddress value={row.email} /></strong>{row.name !== row.email && <p>{row.name}</p>}</div>
                  <span className="badge-muted">{row.mailRole === "super" ? "Super admin" : "Admin"}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Modal>
    </section>
  );
}
