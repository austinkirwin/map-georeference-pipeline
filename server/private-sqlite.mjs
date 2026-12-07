import { closeSync, constants, lstatSync, openSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function outside(parent, target) {
  const path = relative(parent, target);
  return path === ".." || path.startsWith(".." + sep) || isAbsolute(path);
}

function checkDirectoryChain(path, uid) {
  let current = resolve(path);
  for (;;) {
    const info = lstatSync(current);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error("Private storage directory and its parents must not be symbolic links.");
    }
    // Sticky root/user-owned parents such as /tmp protect directory entries.
    if (
      (info.uid !== uid && info.uid !== 0) ||
      ((info.mode & 0o022) !== 0 && (info.mode & 0o1000) === 0)
    ) {
      throw new Error("Private storage directory has an untrusted parent.");
    }
    const parent = dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

/**
 * Open a fixed-name SQLite database only inside a private POSIX directory
 * outside this checkout. Caller supplies persistent storage and backups.
 * Windows mode bits cannot verify ACLs, so Windows deliberately fails closed.
 * Requires Node >=22.13 with node:sqlite enabled.
 */
export async function openPrivateSqlite({ storageDir, filename }) {
  if (typeof storageDir !== "string" || !isAbsolute(storageDir)) {
    throw new Error("A private absolute storage directory is required.");
  }
  if (typeof filename !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}\.sqlite$/.test(filename)) {
    throw new Error("A safe private database filename is required.");
  }
  const root = realpathSync(storageDir);
  const repoRoot = realpathSync(REPOSITORY_ROOT);
  if (!outside(repoRoot, root)) throw new Error("Private storage must be outside the repository.");
  if (process.platform === "win32" || typeof process.geteuid !== "function") {
    throw new Error(
      "Private storage requires verified POSIX filesystem ownership and permissions."
    );
  }
  checkDirectoryChain(storageDir, process.geteuid());
  const rootInfo = statSync(root);
  if (
    !rootInfo.isDirectory() ||
    rootInfo.uid !== process.geteuid() ||
    (rootInfo.mode & 0o077) !== 0
  ) {
    throw new Error(
      "Private storage directory must be owned by this user and inaccessible to others."
    );
  }
  const databasePath = resolve(root, filename);
  try {
    const descriptor = openSync(
      databasePath,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0),
      0o600
    );
    closeSync(descriptor);
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
  }
  const databaseInfo = lstatSync(databasePath);
  if (
    !databaseInfo.isFile() ||
    databaseInfo.isSymbolicLink() ||
    databaseInfo.nlink !== 1 ||
    databaseInfo.uid !== process.geteuid() ||
    (databaseInfo.mode & 0o077) !== 0 ||
    dirname(realpathSync(databasePath)) !== root
  ) {
    throw new Error("Private database must be owner-only and inside the private directory.");
  }
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import("node:sqlite"));
  } catch {
    throw new Error("Private storage requires Node 22.13 or newer with node:sqlite enabled.");
  }
  return new DatabaseSync(databasePath);
}
