import { createContext, useContext, useLayoutEffect } from "react";

export interface DraftState { dirty: boolean; saving: boolean }
export const DraftContext = createContext<(state: DraftState) => void>(() => {});

/** One active editor per route. Keep drafts in memory and clear the guard on unmount. */
export function useUnsavedChanges(dirty: boolean, saving = false) {
  const setDraft = useContext(DraftContext);
  useLayoutEffect(() => {
    setDraft({ dirty, saving });
    return () => setDraft({ dirty: false, saving: false });
  }, [dirty, saving, setDraft]);
}
