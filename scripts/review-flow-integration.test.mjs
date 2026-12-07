/* global Headers, Request, Response */
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { demoProject } from "../src/data/demoProject";
import { analyzeGeoreference } from "../src/lib/georeference";
import { buildReviewSubmission } from "../src/lib/reviewSubmission";
import { freezeReviewRequest, sendReviewRequest } from "../src/lib/reviewHandoffClient";
import {
  freezeChatMessage,
  getReviewChat,
  sendReviewChatMessage
} from "../src/lib/reviewChatClient";
import { createReviewApi } from "../server/review-api.mjs";
import { createInMemoryReviewJournalForTests } from "../server/review-journal.mjs";
import { createOpenAIReviewClient } from "../server/openai-review-session.mjs";

describe("offline dedicated review flow", () => {
  it("passes a Page draft through the API and journal into a mock review chat", async () => {
    const journal = await createInMemoryReviewJournalForTests();
    try {
      const origin = "https://pages.example";
      const service = "https://review.example";
      const actorId = "reviewer-1";
      const repository = "example/repository";
      const imageBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
      const imageHash = createHash("sha256").update(imageBytes).digest("hex");
      const submission = buildReviewSubmission({
        project: demoProject,
        points: demoProject.controlPoints,
        analysis: analyzeGeoreference(demoProject.controlPoints, 4000, 3000),
        issueNumber: 12,
        round: 1,
        reviewerGuidance: "Please review Fit 2.",
        suggestionPins: [
          { id: "note-1", historicPixel: { x: 25, y: 75 }, comment: "Check this intersection." }
        ],
        image: { kind: "repository-review-copy", sha256: imageHash },
        createdAt: "2026-01-01T00:00:00.000Z"
      });
      const providerFetch = vi.fn(async (url, options) => {
        if (url.endsWith("/agents/sessions") && options.method === "POST")
          return Response.json({ id: "private_session", status: "in_progress" }, { status: 201 });
        if (url.endsWith("/private_session") && options.method === "GET")
          return Response.json({ id: "private_session", status: "completed" });
        if (url.includes("/private_session/items?") && options.method === "GET")
          return Response.json({
            data: [
              {
                id: "provider_item",
                type: "message",
                role: "assistant",
                status: "completed",
                content: [{ type: "output_text", text: "Draft review; verify Fit 2." }]
              }
            ],
            has_more: false,
            last_id: "provider_item"
          });
        if (url.endsWith("/private_session/events") && options.method === "POST")
          return new Response(null, { status: 202 });
        throw new Error("Unexpected mock provider request");
      });
      const provider = createOpenAIReviewClient({
        environment: { OPENAI_API_KEY: "fake-key", OPENAI_REVIEW_MODEL: "fake-model" },
        fetchImplementation: providerFetch
      });
      let issueState = "open";
      const readIssueStatus = vi.fn(async () => issueState);
      const writeIssueClosed = vi.fn(async () => {
        issueState = "closed";
      });
      const close = vi.fn(async ({ submissionId }) => {
        const claim = journal.claimClose(submissionId);
        if (claim.status === "previously_completed") {
          return { closed: (await readIssueStatus()) === "closed" };
        }
        if (claim.status !== "claimed") return { closed: false };
        await writeIssueClosed();
        journal.recordClose(submissionId, "closed");
        return { closed: true };
      });
      const followups = new Map();
      const handler = createReviewApi({
        allowedOrigin: origin,
        authenticate: async () => ({ actorId, csrfToken: "abcdefghijklmnopqrstuvwxyz123456" }),
        submissionAdapters: {
          repository,
          authorizeIssue: async ({ issueNumber, mapId }) => ({
            allowed: issueNumber === 12,
            mapMatches: mapId === demoProject.id
          }),
          saveDraft: journal.saveDraft,
          enqueueReview: async ({ submissionId }) => {
            const claim = journal.claimDelivery(submissionId);
            if (claim.status === "delivered")
              return {
                accepted: true,
                reviewInputsReady: true,
                delivered: true,
                receipt: claim.receipt,
                chatRef: claim.chatRef
              };
            if (claim.status !== "claimed") return { accepted: false };
            const stored = journal.readOwned(submissionId, { repository, actorId });
            const created = await provider.createReviewSession({
              submission: JSON.parse(stored.submissionBytes.toString()),
              imageBytes
            });
            if (!created.imageChecksumVerified || !created.modelImageAttached)
              throw new Error("Review image unavailable to model");
            journal.recordDelivered(submissionId, {
              receipt: "mock-receipt",
              chatRef: created.sessionId,
              reviewInputsReady: true
            });
            return {
              accepted: true,
              reviewInputsReady: true,
              delivered: true,
              receipt: "mock-receipt",
              chatRef: created.sessionId
            };
          },
          closeIssue: close
        },
        // This offline fixture stands in for a fresh authorization check.
        authorizeChat: async ({ actorId: currentActor, submissionId }) =>
          Boolean(journal.readOwned(submissionId, { repository, actorId: currentActor })),
        getChat: async ({ actorId: currentActor, submissionId }) => {
          const stored = journal.readOwned(submissionId, { repository, actorId: currentActor });
          if (!stored?.chatRef) return undefined;
          const status = await provider.getReviewSession({ sessionId: stored.chatRef });
          const items = await provider.listReviewItems({ sessionId: stored.chatRef });
          return { status: status.status, messages: items.messages, nextCursor: null };
        },
        sendMessage: async ({ actorId: currentActor, submissionId, message, idempotencyKey }) => {
          const stored = journal.readOwned(submissionId, { repository, actorId: currentActor });
          if (!stored?.chatRef) return undefined;
          const previous = followups.get(idempotencyKey);
          if (previous && previous !== message) throw new Error("conflicting retry");
          if (!previous) {
            await provider.sendReviewMessage({
              sessionId: stored.chatRef,
              message,
              idempotencyKey
            });
            followups.set(idempotencyKey, message);
          }
          return { accepted: true };
        }
      });
      // In-process fetch shim: no socket, DNS, GitHub or OpenAI traffic.
      const browserFetch = vi.fn((url, options = {}) => {
        const headers = new Headers(options.headers);
        headers.set("Origin", origin);
        return handler(new Request(url, { ...options, headers }));
      });
      const frozen = freezeReviewRequest(
        submission,
        "12345678-1234-4234-8234-123456789abc",
        service
      );
      const result = await sendReviewRequest(service, frozen, browserFetch);
      expect(result.kind).toBe("receipt");
      expect(result.receipt).toMatchObject({
        status: "accepted",
        issueState: "closed",
        deliveryState: "delivered"
      });
      const submissionId = result.receipt.submissionId;
      const replay = await sendReviewRequest(service, frozen, browserFetch);
      expect(replay).toEqual(result);
      issueState = "open"; // A human reopens the Issue after the original submission.
      const reopenedReplay = await sendReviewRequest(service, frozen, browserFetch);
      expect(reopenedReplay).toMatchObject({
        kind: "receipt",
        receipt: { status: "partial", issueState: "unknown", deliveryState: "delivered" }
      });
      expect(issueState).toBe("open");
      expect(writeIssueClosed).toHaveBeenCalledTimes(1);
      expect(readIssueStatus).toHaveBeenCalledTimes(2);
      expect(
        providerFetch.mock.calls.filter(([url]) => url.endsWith("/agents/sessions"))
      ).toHaveLength(1);
      const createRequest = providerFetch.mock.calls.find(([url]) =>
        url.endsWith("/agents/sessions")
      );
      const sent = JSON.parse(createRequest[1].body);
      const draftFile = sent.environment.files.find((file) =>
        file.path.endsWith("review-submission.json")
      );
      const deliveredDraft = JSON.parse(Buffer.from(draftFile.data, "base64").toString("utf8"));
      expect(deliveredDraft.suggestionPins).toEqual([
        { id: "note-1", historicPixel: { x: 25, y: 75 }, comment: "Check this intersection." }
      ]);
      const chat = await getReviewChat(service, submissionId, browserFetch);
      expect(chat.kind).toBe("snapshot");
      expect(chat.snapshot.messages[0]).toMatchObject({
        role: "assistant",
        text: "Draft review; verify Fit 2."
      });
      expect(chat.snapshot.messages[0].id).toMatch(/^[a-f0-9]{64}$/);
      expect(JSON.stringify(chat)).not.toContain("private_session");
      const message = freezeChatMessage(
        service,
        submissionId,
        "Check the intersection again.",
        "22345678-1234-4234-8234-123456789abc"
      );
      expect(await sendReviewChatMessage(service, submissionId, message, browserFetch)).toEqual({
        kind: "accepted"
      });
      expect(await sendReviewChatMessage(service, submissionId, message, browserFetch)).toEqual({
        kind: "accepted"
      });
      expect(providerFetch.mock.calls.filter(([url]) => url.endsWith("/events"))).toHaveLength(1);
      expect(close).toHaveBeenCalledTimes(3); // Each replay consults the journal, with no new close.
    } finally {
      journal.close();
    }
  });
});
