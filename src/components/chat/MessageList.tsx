"use client";

import { useEffect, useRef } from "react";
import type { ChatMessage } from "@/hooks/useMessages";

export function MessageList({ messages }: { messages: ChatMessage[] }) {
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  if (messages.length === 0) {
    return <div className="empty">No messages yet — say something encrypted.</div>;
  }

  return (
    <div className="msglist">
      {messages.map((m) => (
        <div key={m.id} className="msg">
          <div className="msg-head">
            <span className="msg-author">{m.author}</span>
            <span className="msg-time">
              {new Date(m.timestamp).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              })}
            </span>
          </div>
          <div className={`msg-body${m.decrypted ? "" : " locked"}`}>{m.body}</div>
        </div>
      ))}
      <div ref={endRef} />
    </div>
  );
}
