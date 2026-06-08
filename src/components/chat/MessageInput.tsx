"use client";

import { useState } from "react";

export function MessageInput({
  disabled,
  onSend,
}: {
  disabled?: boolean;
  onSend: (text: string) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true);
    try {
      await onSend(t);
      setText("");
    } catch (e) {
      console.error("send failed", e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="composer">
      <input
        type="text"
        value={text}
        placeholder={disabled ? "Waiting for channel key…" : "Message (encrypted before it leaves)"}
        disabled={disabled || busy}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void submit();
          }
        }}
      />
      <button onClick={submit} disabled={disabled || busy || !text.trim()}>
        {busy ? "…" : "Send"}
      </button>
    </div>
  );
}
