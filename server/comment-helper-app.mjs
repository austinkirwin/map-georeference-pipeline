import { createCommentHelperHandler } from "./comment-helper.mjs";
import { createCommentService, createConfiguredIssueResolver } from "./comment-service.mjs";
import { openGitHubSessionStore } from "./github-session-store.mjs";
import { openIssueCommentJournal } from "./issue-comment-journal.mjs";
import { createRenderHandler } from "./render-host.mjs";

/**
 * Assemble a hosted helper using explicit operator configuration. This does
 * not start a server. The host must provide HTTPS, an encrypted private
 * persistent POSIX volume, backups, request rate limiting, and a verified
 * Issue-to-map registry. No in-memory production fallback is provided.
 */
export async function openCommentHelperApp({
  helperOrigin,
  pagesOrigin,
  repository,
  issueBindings,
  clientId,
  clientSecret,
  sessionKey,
  storageDir,
  distDir
}) {
  // Validate the public origin and binding registry before touching storage.
  const helperHandler = createCommentHelperHandler({ pagesOrigin });
  createConfiguredIssueResolver(repository, issueBindings);
  const sessions = await openGitHubSessionStore({ storageDir, key: sessionKey });
  let journal;
  try {
    journal = await openIssueCommentJournal({ storageDir });
    const service = createCommentService({
      origin: helperOrigin,
      repository,
      clientId,
      clientSecret,
      sessionStore: sessions,
      commentJournal: journal,
      issueBindings
    });
    const handler = createRenderHandler({
      distDir,
      origin: helperOrigin,
      authHandler: service.authHandler,
      reviewHandler: service.reviewHandler,
      helperHandler
    });
    return {
      handler,
      close() {
        try {
          journal.close();
        } finally {
          sessions.close();
        }
      }
    };
  } catch (error) {
    try {
      journal?.close();
    } finally {
      sessions.close();
    }
    throw error;
  }
}
