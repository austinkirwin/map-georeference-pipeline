import { useRef, useState } from "react";
import { resolveReviewService } from "../lib/reviewHandoffClient";
import {
  freezeChatMessage,
  getReviewChat,
  MAX_CHAT_MESSAGE_LENGTH,
  sendReviewChatMessage,
  type FrozenChatMessage,
  type ReviewChatMessage,
  type ReviewChatSnapshot,
  type ReviewChatSendResult
} from "../lib/reviewChatClient";

interface ReviewChatProps {
  /** Public service origin only; credentials remain on the server. */
  serviceUrl?: string;
  submissionId: string;
}

/** Isolated UI for a configured review service; no endpoint is provided by Pages. */
export function ReviewChat({ serviceUrl, submissionId }: ReviewChatProps) {
  const service = resolveReviewService(serviceUrl);
  const origin = service.state === "ready" ? service.origin : "";
  const validId = /^[a-f0-9]{64}$/.test(submissionId);
  const context = `${origin}|${submissionId}`;
  const contextRef = useRef(context);
  contextRef.current = context;
  const pending = useRef<FrozenChatMessage | undefined>(undefined);
  const busyRef = useRef(false);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [draft, setDraft] = useState("");
  const [savedSnapshot, setSavedSnapshot] = useState<{
    context: string;
    value: ReviewChatSnapshot;
  }>();
  const [readError, setReadError] = useState<{
    context: string;
    value: "authentication" | "unavailable";
  }>();
  const [sendResult, setSendResult] = useState<{ context: string; value: ReviewChatSendResult }>();
  const snapshot = savedSnapshot?.context === context ? savedSnapshot.value : undefined;
  const pendingMismatch = Boolean(
    pending.current &&
    (pending.current.origin !== origin || pending.current.submissionId !== submissionId)
  );
  const validContext = Boolean(origin && validId);

  async function load(after?: string) {
    if (!validContext || loading) return;
    const startedContext = context;
    setLoading(true);
    const result = await getReviewChat(origin, submissionId, fetch, after);
    if (contextRef.current !== startedContext) {
      setLoading(false);
      return;
    }
    if (result.kind === "snapshot") {
      setReadError(undefined);
      setSavedSnapshot((previous) => {
        if (!after || previous?.context !== startedContext) {
          return { context: startedContext, value: result.snapshot };
        }
        const known = new Set(previous.value.messages.map((message) => message.id));
        return {
          context: startedContext,
          value: {
            ...result.snapshot,
            messages: [
              ...previous.value.messages,
              ...result.snapshot.messages.filter((message) => !known.has(message.id))
            ]
          }
        };
      });
    } else {
      setReadError({ context: startedContext, value: result.kind });
    }
    setLoading(false);
  }

  async function send() {
    if (!validContext || busyRef.current || pendingMismatch) return;
    let request = pending.current;
    if (!request) {
      try {
        if (!globalThis.crypto?.randomUUID) throw new Error("A secure identifier is unavailable.");
        request = freezeChatMessage(origin, submissionId, draft, globalThis.crypto.randomUUID());
        pending.current = request;
      } catch {
        setSendResult({ context, value: { kind: "unavailable" } });
        return;
      }
    }
    const startedContext = context;
    busyRef.current = true;
    setSending(true);
    const result = await sendReviewChatMessage(origin, submissionId, request);
    busyRef.current = false;
    setSending(false);
    setSendResult({ context: startedContext, value: result });
    if (result.kind === "accepted" && contextRef.current === startedContext) {
      pending.current = undefined;
      setDraft("");
    }
  }

  return (
    <section className="panel" aria-label="Dedicated map review chat">
      <h2>Map review chat</h2>
      <p className="panel-note">
        This discussion is a draft research review. Check landmark evidence, fit and independent
        check residuals before accepting a proposed change.
      </p>
      {!validContext ? (
        <p className="panel-note" role="status">
          A configured review service and valid submission are required.
        </p>
      ) : (
        <button
          className="text-button"
          type="button"
          onClick={() => void load()}
          disabled={loading}
        >
          {loading ? "Loading…" : snapshot ? "Refresh review" : "Load review"}
        </button>
      )}
      {readError?.context === context ? (
        <p className="panel-note" role="alert">
          {readError.value === "authentication"
            ? "Sign in to the review service to open this review."
            : "The review could not be loaded. Check the service and try again."}
        </p>
      ) : null}
      {snapshot ? (
        <>
          <p className="panel-note" role="status">
            {snapshot.status === "queued"
              ? "Review queued; analysis has not completed."
              : snapshot.status === "running"
                ? "Analysis is in progress."
                : snapshot.status === "failed"
                  ? "The review service reported a failure."
                  : "The review is complete; inspect its findings and uncertainty."}
          </p>
          <ReviewChatMessages messages={snapshot.messages} />
          {snapshot.nextCursor ? (
            <button
              className="text-button"
              type="button"
              disabled={loading}
              onClick={() => void load(snapshot.nextCursor ?? undefined)}
            >
              Load more messages
            </button>
          ) : null}
        </>
      ) : null}
      {pendingMismatch ? (
        <p className="panel-note" role="alert">
          A message is awaiting confirmation in another review. Return to that review and check its
          status before retrying.
        </p>
      ) : null}
      <label className="field-label" htmlFor={`review-chat-${submissionId}`}>
        Follow-up suggestions
      </label>
      <textarea
        id={`review-chat-${submissionId}`}
        value={draft}
        maxLength={MAX_CHAT_MESSAGE_LENGTH}
        rows={3}
        disabled={!validContext || sending || Boolean(pending.current)}
        onChange={(event) => setDraft(event.target.value)}
      />
      {pending.current && !pendingMismatch ? (
        <p className="panel-note">Retry sends the same message with the same request ID.</p>
      ) : null}
      <button
        className="text-button"
        type="button"
        disabled={
          !validContext || sending || pendingMismatch || (!pending.current && !draft.trim())
        }
        onClick={() => void send()}
      >
        {sending ? "Sending…" : pending.current ? "Retry same message" : "Send follow-up"}
      </button>
      {sendResult?.context === context ? (
        <p className="panel-note" role="status">
          {sendResult.value.kind === "accepted"
            ? "Follow-up accepted. Refresh to check for a response."
            : sendResult.value.kind === "authentication"
              ? "Sign in to the review service before retrying."
              : sendResult.value.kind === "indeterminate"
                ? "The result is unconfirmed. Check the review before retrying the same message."
                : "The review service is unavailable. Retry the same message when it is ready."}
        </p>
      ) : null}
    </section>
  );
}

/** Server and model output is untrusted; React renders every message as text. */
export function ReviewChatMessages({ messages }: { messages: ReviewChatMessage[] }) {
  return (
    <div aria-label="Review messages" role="log" aria-live="polite">
      {messages.map((message) => (
        <div key={message.id}>
          <strong>{message.role === "user" ? "Reviewer" : "Assistant"}</strong>
          <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{message.text}</p>
        </div>
      ))}
    </div>
  );
}
