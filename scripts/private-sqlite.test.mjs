import { Buffer } from "node:buffer";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { openPrivateSqlite } from "../server/private-sqlite.mjs";
import { openGitHubSessionStore } from "../server/github-session-store.mjs";
import { openReviewJournal } from "../server/review-journal.mjs";

const key = Buffer.alloc(32, 3);
const session = {
  actorId: "42",
  csrfToken: "c".repeat(43),
  accessToken: "ghu_secret",
  expiresAt: 1000100
};

function temporaryDirectory() {
  const directory = mkdtempSync(join(tmpdir(), "private-sqlite-test-"));
  return {
    directory,
    cleanup() {
      if (!resolve(directory).startsWith(resolve(tmpdir()) + sep + "private-sqlite-test-")) {
        throw new Error("Unexpected fixture directory.");
      }
      rmSync(directory, { recursive: true, force: true });
    }
  };
}

describe("private SQLite opener", () => {
  it("rejects relative paths, unsafe file names, repository paths, and invalid keys", async () => {
    await expect(
      openPrivateSqlite({ storageDir: "relative", filename: "review.sqlite" })
    ).rejects.toThrow();
    await expect(
      openPrivateSqlite({ storageDir: tmpdir(), filename: "../bad.sqlite" })
    ).rejects.toThrow();
    await expect(
      openPrivateSqlite({ storageDir: process.cwd(), filename: "review.sqlite" })
    ).rejects.toThrow("outside the repository");
    await expect(
      openGitHubSessionStore({ storageDir: tmpdir(), key: Buffer.alloc(1) })
    ).rejects.toThrow();
  });

  it.skipIf(process.platform !== "win32")(
    "fails closed on Windows without ACL verification",
    async () => {
      const fixture = temporaryDirectory();
      try {
        await expect(
          openGitHubSessionStore({ storageDir: fixture.directory, key })
        ).rejects.toThrow("POSIX");
        expect(existsSync(join(fixture.directory, "github-review-sessions.sqlite"))).toBe(false);
      } finally {
        fixture.cleanup();
      }
    }
  );

  it.skipIf(process.platform === "win32")(
    "persists encrypted sessions separately from the journal in an owner-only volume",
    async () => {
      const fixture = temporaryDirectory();
      try {
        const opened = await openGitHubSessionStore({
          storageDir: fixture.directory,
          key,
          now: () => 1000000
        });
        await opened.putSession("a".repeat(64), session);
        opened.close();
        const reopened = await openGitHubSessionStore({
          storageDir: fixture.directory,
          key,
          now: () => 1000000
        });
        expect(await reopened.getSession("a".repeat(64))).toEqual(session);
        reopened.close();
        const journal = await openReviewJournal({ storageDir: fixture.directory });
        journal.close();
        for (const name of ["github-review-sessions.sqlite", "review-journal.sqlite"]) {
          expect(statSync(join(fixture.directory, name)).mode & 0o077).toBe(0);
        }
      } finally {
        fixture.cleanup();
      }
    }
  );

  it.skipIf(process.platform === "win32")(
    "rejects loose directory permissions and linked database paths",
    async () => {
      const fixture = temporaryDirectory();
      try {
        chmodSync(fixture.directory, 0o755);
        await expect(
          openGitHubSessionStore({ storageDir: fixture.directory, key })
        ).rejects.toThrow();
        chmodSync(fixture.directory, 0o700);
        const dbPath = join(fixture.directory, "github-review-sessions.sqlite");
        const other = join(fixture.directory, "other-file");
        writeFileSync(other, "not a db", { mode: 0o600 });
        symlinkSync(other, dbPath);
        await expect(
          openGitHubSessionStore({ storageDir: fixture.directory, key })
        ).rejects.toThrow();
        unlinkSync(dbPath);
        linkSync(other, dbPath);
        await expect(
          openGitHubSessionStore({ storageDir: fixture.directory, key })
        ).rejects.toThrow();
      } finally {
        fixture.cleanup();
      }
    }
  );
});
