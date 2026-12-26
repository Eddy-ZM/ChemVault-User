import { Outlet, useBlocker } from "react-router-dom";
import { useEffect, useState } from "react";
import { DraftContext, type DraftState } from "../lib/useUnsavedChanges";
import { ConfirmDialog } from "./Modal";
import { useToast } from "./Toast";
import { Sidebar } from "./Sidebar";
import { Topbar } from "./Topbar";
import { CommandPalette } from "./CommandPalette";
import { UserSystemFooter } from "./UserSystemFooter";

export function Layout() {
  const [draft, setDraft] = useState<DraftState>({ dirty: false, saving: false });
  const { notify } = useToast();
  const blocker = useBlocker(draft.dirty || draft.saving);

  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (draft.saving) {
      blocker.reset();
      notify({ title: "Wait for the save to finish", tone: "info" });
    } else if (!draft.dirty) blocker.proceed();
  }, [blocker, draft, notify]);

  useEffect(() => {
    if (!draft.dirty && !draft.saving) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [draft]);

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 ||
          event.ctrlKey === event.metaKey || event.altKey || event.shiftKey ||
          !["k", "/"].includes(event.key.toLowerCase())) return;
      const editing = event.composedPath().some((node) => node instanceof HTMLElement && (
        node.isContentEditable || node.matches("input,textarea,select,[role=textbox],[role=searchbox],[role=combobox],[role=application],dialog")
      ));
      if (editing || document.querySelector('[aria-modal="true"],dialog[open]') ||
          document.querySelector("cv-products")?.shadowRoot?.querySelector("dialog[open]")) return;

      event.preventDefault();
      if (document.activeElement === document.body) {
        const search = document.querySelector<HTMLElement>(".command-button");
        const opener = search?.getClientRects().length ? search : document.querySelector<HTMLElement>(".account-menu-toggle");
        opener?.focus({ preventScroll: true });
      }
      setCommandOpen(true);
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, []);

  return (
    <div className="app-shell">
      <Topbar draft={draft} onMenu={() => setSidebarOpen(true)} onCommand={() => setCommandOpen(true)} />
      <div className="account-body">
        <Sidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} onCommand={() => setCommandOpen(true)} />
        <div className="account-content">
          <main id="main" tabIndex={-1}>
            <DraftContext.Provider value={setDraft}><Outlet /></DraftContext.Provider>
          </main>
          <UserSystemFooter />
        </div>
      </div>
      <ConfirmDialog
        open={blocker.state === "blocked" && draft.dirty && !draft.saving}
        title="Discard unsaved changes?"
        description="Leaving this page will discard your changes. Stay to review them before saving."
        confirmLabel="Discard and leave" cancelLabel="Stay on page" tone="danger"
        onCancel={() => blocker.reset?.()} onConfirm={() => blocker.proceed?.()}
      />
      <CommandPalette open={commandOpen} onOpenChange={setCommandOpen} />
    </div>
  );
}
