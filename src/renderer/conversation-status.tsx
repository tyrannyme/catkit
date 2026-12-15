import { useEffect, useState } from "react";
import { reasoningLabels } from "@shared/reasoning.ts";
import { Brain, CircleCheck, CircleX, LoaderCircle, X } from "@/icons.tsx";
import { ProviderLogo } from "@/provider-logos.tsx";
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuTrigger,
} from "@/components/ui/menu.tsx";
import {
  conversationDetail,
  conversationDetailParts,
  conversationKey,
  conversations,
  mostUrgent,
  useConversationStatuses,
  type AttentionEvent,
  type ConversationDetail,
  type ConversationState,
  type ConversationStatus,
} from "./conversations.ts";
import { blenderWaitLabel } from "./chat-failure.ts";
import "./conversation-status.css";

/**
 * A conversation's model, effort and spend with the composer's icons: the provider's
 * logo before the model and the effort picker's brain, in its colour, before the effort.
 */
export function ConversationDetailLine({ detail }: { detail: ConversationDetail }) {
  const { provider, model, effort, cost } = conversationDetailParts(detail);
  return (
    <span className="conversation-detail" title={conversationDetail(detail)}>
      {provider && <ProviderLogo provider={provider} />}
      {model}
      {effort && (
        <>
          {" · "}
          <Brain size={12} aria-hidden="true" className={`effort-${effort}`} />
          {reasoningLabels[effort]}
          <span className="conversation-detail-hidden"> effort</span>
        </>
      )}
      {cost && ` · ${cost}`}
    </span>
  );
}

const labels: Record<ConversationState, string> = {
  running: "Running",
  approval: "Waiting for your approval",
  finished: "Finished",
  failed: "Failed",
  idle: "",
};

/**
 * What a conversation is doing, as a small mark beside its name: a spinner while it
 * runs, a blue count when it waits for the user, green or red once it has ended. Given
 * several, it shows the most urgent, with their count of approvals.
 */
export function ConversationBadge({
  status,
  summary = false,
}: {
  status: ConversationStatus | ConversationStatus[] | undefined;
  /** For a menu trigger: only states that need a look, not other running ones. */
  summary?: boolean;
}) {
  const list = Array.isArray(status) ? status : status ? [status] : [];
  const state = mostUrgent(list.map((item) => item.state));
  if (!state || state === "idle" || (summary && state === "running")) return null;
  const approvals = list.reduce((sum, item) => sum + item.approvals, 0);
  const label =
    state === "approval"
      ? `${approvals} waiting for your approval`
      : summary
        ? `A conversation ${labels[state].toLowerCase()}`
        : labels[state];
  return (
    <span className={`conversation-badge is-${state}`} title={label} aria-label={label} role="img">
      {state === "running" ? (
        <LoaderCircle size={12} className="spin" aria-hidden="true" />
      ) : state === "approval" ? (
        approvals
      ) : state === "finished" ? (
        <CircleCheck size={12} aria-hidden="true" />
      ) : (
        <CircleX size={12} aria-hidden="true" />
      )}
    </span>
  );
}

function describe(status: ConversationStatus): string {
  if (status.state === "running" && status.blenderWait) return blenderWaitLabel(status.blenderWait);
  return status.state === "approval"
    ? status.approvals === 1
      ? "Waiting for your approval"
      : `${status.approvals} approvals waiting`
    : labels[status.state];
}

/**
 * The status bar's count of conversations at work, with a menu of every running,
 * waiting or newly ended one across packs; choosing one opens it.
 */
export function ConversationsIndicator({
  onOpen,
}: {
  onOpen(packId: string, threadId: string): void;
}) {
  const statuses = useConversationStatuses().filter((item) => item.state !== "idle");
  if (!statuses.length) return null;
  const count = (state: ConversationState) => statuses.filter((item) => item.state === state);
  const running = count("running").length;
  const approvals = count("approval").reduce((sum, item) => sum + item.approvals, 0);
  const finished = count("finished").length;
  const failed = count("failed").length;
  const parts = [
    running && `${running} running`,
    approvals && `${approvals} waiting for approval`,
    finished && `${finished} finished`,
    failed && `${failed} failed`,
  ].filter(Boolean);
  return (
    <Menu>
      <MenuTrigger
        className={`status-bar-conversations${approvals ? " has-approval" : ""}`}
        aria-label={`Conversations: ${parts.join(", ")}`}
      >
        <ConversationBadge status={statuses} />
        {parts.join(" · ")}
      </MenuTrigger>
      <MenuContent side="top" align="end" className="conversations-menu">
        <MenuGroup>
          <MenuLabel>Conversations</MenuLabel>
          {statuses.map((status) => (
            <MenuItem
              key={conversationKey(status.packId, status.threadId)}
              rich
              className="conversations-menu-item"
              onClick={() => onOpen(status.packId, status.threadId)}
            >
              <ConversationBadge status={status} />
              <span className="conversations-menu-text">
                <strong>{status.title}</strong>
                <span>
                  {status.packName} · {describe(status)}
                </span>
                {status.detail && <ConversationDetailLine detail={status.detail} />}
              </span>
            </MenuItem>
          ))}
        </MenuGroup>
      </MenuContent>
    </Menu>
  );
}

type Notice = AttentionEvent & { id: string; nonce: number };
let nonces = 0;

/**
 * A toast with Open for each conversation the user isn't looking at that needs them: an
 * approval stays until they open or dismiss it, so a paid request never waits
 * unseen; a finished one fades like other confirmations. Dismissing a finished or
 * failed one also clears its mark.
 */
export function ConversationToasts({ onOpen }: { onOpen(packId: string, threadId: string): void }) {
  const [notices, setNotices] = useState<Notice[]>([]);
  useEffect(
    () =>
      conversations.onAttention((event) => {
        const id = `${conversationKey(event.status.packId, event.status.threadId)}:${event.kind}`;
        const nonce = ++nonces;
        setNotices((current) => [
          ...current.filter((item) => item.id !== id),
          { ...event, id, nonce },
        ]);
        // Fades only this notice, not a newer one about the same conversation.
        if (event.kind !== "approval")
          setTimeout(
            () => setNotices((current) => current.filter((item) => item.nonce !== nonce)),
            6000,
          );
      }),
    [],
  );
  // Opening the conversation by any route answers its notices.
  const statuses = useConversationStatuses();
  useEffect(() => {
    setNotices((current) =>
      current.filter((notice) => {
        const key = conversationKey(notice.status.packId, notice.status.threadId);
        if (conversations.visible === key) return false;
        return (
          notice.kind !== "approval" ||
          statuses.some(
            (status) =>
              status.packId === notice.status.packId &&
              status.threadId === notice.status.threadId &&
              status.approvals > 0,
          )
        );
      }),
    );
  }, [statuses]);
  if (!notices.length) return null;
  const dismiss = (notice: Notice) =>
    setNotices((current) => current.filter((item) => item.nonce !== notice.nonce));
  return (
    <div className="conversation-toasts">
      {notices.map((notice) => (
        <div
          className={`toast conversation-toast is-${notice.kind}`}
          role={notice.kind === "approval" ? "alert" : "status"}
          key={notice.nonce}
        >
          <ConversationBadge status={notice.status} />
          <span>
            <strong>{notice.status.title}</strong>
            {notice.kind === "approval"
              ? " is waiting for your approval"
              : notice.kind === "failed"
                ? " stopped with an error"
                : " finished"}
            <span className="conversation-toast-pack"> · {notice.status.packName}</span>
          </span>
          <button
            type="button"
            className="toast-action"
            onClick={() => {
              dismiss(notice);
              onOpen(notice.status.packId, notice.status.threadId);
            }}
          >
            Open
          </button>
          <button
            type="button"
            className="toast-close"
            aria-label="Dismiss"
            onClick={() => {
              dismiss(notice);
              if (notice.kind !== "approval")
                conversations.unflag(conversationKey(notice.status.packId, notice.status.threadId));
            }}
          >
            <X size={16} />
          </button>
        </div>
      ))}
    </div>
  );
}
