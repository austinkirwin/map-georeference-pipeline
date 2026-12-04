import { useRef, useState } from "react";
import {
  freezeReviewRequest,
  isSameReviewRequest,
  resolveReviewService,
  sendReviewRequest,
  type FrozenReviewRequest,
  type HandoffResult,
  type ReviewSubmission
} from "../lib/reviewHandoffClient";

interface ReviewHandoffSubmissionProps {
  /** Public service origin supplied by the deployer; never an API key or token. */
  serviceUrl?: string;
  mapId: string;
  issueNumber?: number;
  disabled?: boolean;
  /** Captures the current points and suggestions only after the user clicks. */
  prepareSubmission: () => Promise<ReviewSubmission>;
}

/** Optional hosted integration; no review service is configured by default. */
export function ReviewHandoffSubmission({
  serviceUrl,
  mapId,
  issueNumber,
  disabled = false,
  prepareSubmission
}: ReviewHandoffSubmissionProps) {
  const service = resolveReviewService(serviceUrl);
  const requestRef = useRef<FrozenReviewRequest | undefined>(undefined);
  const busyRef = useRef(false);
  const currentContext = useRef({
    mapId,
    issueNumber,
    origin: service.state === "ready" ? service.origin : undefined
  });
  currentContext.current = {
    mapId,
    issueNumber,
    origin: service.state === "ready" ? service.origin : undefined
  };
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<HandoffResult>();
  const [preparationError, setPreparationError] = useState(false);
  const validIssue = Number.isSafeInteger(issueNumber) && (issueNumber ?? 0) > 0;
  const completed =
    result?.kind === "receipt" &&
    result.receipt.status === "accepted" &&
    result.receipt.deliveryState === "delivered" &&
    result.receipt.issueState === "closed";
  const retry = Boolean(requestRef.current) && !completed;
  const requestMismatch = Boolean(
    requestRef.current &&
    !isSameReviewRequest(
      requestRef.current,
      mapId,
      issueNumber,
      service.state === "ready" ? service.origin : undefined
    )
  );

  async function submit() {
    if (
      service.state !== "ready" ||
      !validIssue ||
      disabled ||
      busyRef.current ||
      completed ||
      requestMismatch
    )
      return;
    busyRef.current = true;
    setBusy(true);
    setPreparationError(false);
    try {
      let request = requestRef.current;
      if (!request) {
        const submission = await prepareSubmission();
        if (
          submission.issueNumber !== issueNumber ||
          submission.mapId !== mapId ||
          !globalThis.crypto?.randomUUID
        ) {
          throw new Error("Cannot prepare a matching Issue request.");
        }
        request = freezeReviewRequest(submission, globalThis.crypto.randomUUID(), service.origin);
        requestRef.current = request;
      }
      if (
        !isSameReviewRequest(
          request,
          currentContext.current.mapId,
          currentContext.current.issueNumber,
          currentContext.current.origin
        )
      )
        return;
      setResult(await sendReviewRequest(service.origin, request));
    } catch {
      setPreparationError(true);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <section aria-label="Submit for AI review">
      <h3>Submit for AI review</h3>
      <p className="panel-note">
        This action requests that the service deliver your draft to a review chat and then close the
        specified Issue. It does not approve landmarks. A queued request is not confirmation that a
        chat exists.
      </p>
      <p className="panel-note">
        The historic image is not included. The service must have an authorized copy of the exact
        image; a repository copy may be available to it, but a local image requires a separate
        authorized transfer. The service must verify the image before using it for analysis.
      </p>
      {service.state !== "ready" ? (
        <p className="panel-note" role="status">
          {service.state === "missing"
            ? "Automatic submission is not configured. Download the draft and share it manually."
            : "The configured review service address is invalid. Automatic submission is unavailable."}
        </p>
      ) : null}
      {!validIssue ? (
        <p className="panel-note">Enter a valid Issue number before submitting.</p>
      ) : (
        <p className="panel-note">
          This request targets map {mapId}, Issue #{issueNumber}.
        </p>
      )}
      {retry ? (
        <p className="panel-note">
          A retry sends the same saved draft with the same request ID; later edits are not included.
          Check the Issue and service status before retrying.
        </p>
      ) : null}
      {requestMismatch ? (
        <p className="panel-note" role="alert">
          An earlier request belongs to a different map, Issue, or review service. Check its status
          before leaving this page; it cannot be retried for the current map.
        </p>
      ) : null}
      <button
        className="text-button"
        disabled={
          service.state !== "ready" ||
          !validIssue ||
          disabled ||
          busy ||
          completed ||
          requestMismatch
        }
        onClick={() => void submit()}
        type="button"
      >
        {busy
          ? "Submitting…"
          : retry
            ? "Retry the same submission"
            : "Submit for AI review and close Issue"}
      </button>
      {preparationError ? (
        <p className="panel-note" role="alert">
          Could not prepare the draft for that Issue. Check the Issue number and try again.
        </p>
      ) : null}
      {result && !requestMismatch ? <HandoffStatus result={result} /> : null}
    </section>
  );
}

function HandoffStatus({ result }: { result: HandoffResult }) {
  if (result.kind === "authentication") {
    return (
      <p className="panel-note" role="alert">
        Sign in to the review service. Your browser may also need to allow its cross-site session
        cookie; no submission was sent.
      </p>
    );
  }
  if (result.kind === "authentication-after-post") {
    return (
      <p className="panel-note" role="alert">
        The service rejected the session or authorization. Check the Issue and service status before
        retrying; cross-site cookies may also be blocked.
      </p>
    );
  }
  if (result.kind === "unavailable") {
    return (
      <p className="panel-note" role="alert">
        The review service could not be reached; no submission was sent.
      </p>
    );
  }
  if (result.kind === "indeterminate") {
    return (
      <p className="panel-note" role="alert">
        The service response could not be confirmed. The draft may have been received or the Issue
        may have closed; check both before retrying.
      </p>
    );
  }
  const { receipt } = result;
  return (
    <p className="panel-note" role="status">
      {receipt.status === "partial"
        ? "The service reports a partial result. "
        : "Service receipt: "}
      {receipt.deliveryState === "delivered"
        ? "Draft delivered to a review chat; analysis may still be pending. "
        : receipt.deliveryState === "queued"
          ? "Draft queued; chat delivery is not confirmed. "
          : receipt.deliveryState === "failed"
            ? "Draft queueing failed. "
            : "Draft queueing is unconfirmed. "}
      {receipt.issueState === "closed"
        ? "Issue reported closed. "
        : "Issue closure is unconfirmed. "}
      {receipt.deliveryState !== "delivered"
        ? "A review chat and access to the image are not confirmed. "
        : ""}
      Reference: {receipt.submissionId}.
    </p>
  );
}
