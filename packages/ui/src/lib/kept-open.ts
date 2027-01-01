"use client";

import { createContext, useContext, useState } from "react";

/** What a `MessageList` keeps for the messages in it, which come and go as the reader scrolls. */
export interface KeptMessage {
  id: string;
  /** What has been opened or closed by hand, by name. */
  open: Map<string, boolean>;
  /** The text of the whole reply this message is a part of. */
  replyText: () => string;
}

export const KeptMessageContext = createContext<KeptMessage | null>(null);

/**
 * Open or closed, remembered by the `MessageList` around it, so it survives scrolling away and back.
 * Follows `initial` until a person decides. Outside a list it is plain state.
 */
export function useKeptOpen(name: string, initial: boolean, onChange?: (open: boolean) => void): [boolean, (open: boolean) => void] {
  const kept = useContext(KeptMessageContext);
  const [chosen, setChosen] = useState(() => kept?.open.get(name));
  const change = (open: boolean) => {
    kept?.open.set(name, open);
    setChosen(open);
    onChange?.(open);
  };
  return [chosen ?? initial, change];
}
