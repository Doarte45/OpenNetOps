import { create } from "zustand";

/** Names of the credentials in the vault, or null while it's locked (when
 *  they can't be known). Lets readiness tell "assigned" from "assigned, but
 *  that credential doesn't exist". Set by App. */
export const useCredentialRefs = create<{ known: string[] | null }>(() => ({ known: null }));
