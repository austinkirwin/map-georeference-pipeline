import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { inspectReviewSubmission } from "./inspect-review-submission.mjs";
import { prepareReviewIssue } from "./prepare-review-issue.mjs";
import { buildPiecewiseWarp } from "../src/lib/piecewiseWarpBuilder.mjs";

const MAX_BYTES = 1024 * 1024;

/** Build a draft from the exact validated source and optional proposed point edits. */
export function buildWarpFromReview(submissionBytes, revisionBytes) {
  inspectReviewSubmission(submissionBytes);
  const source = JSON.parse(submissionBytes.toString("utf8"));
  let points = source.pointData.controlPoints;
  if (revisionBytes) {
    // Validates checksums, source identity, roles, requested alternatives and revisions.
    prepareReviewIssue(submissionBytes, revisionBytes, {
      repositoryData: true,
      allowUnresolvedInheritedWarp: true
    });
    const revision = JSON.parse(revisionBytes.toString("utf8"));
    if (revision.proposedPointSet)
      points = revision.proposedPointSet.points.map((point) => ({ ...point, enabled: true }));
    else {
      const changes = new Map(revision.points.map((point) => [point.id, point]));
      points = points.map((point) => ({ ...point, ...changes.get(point.id) }));
    }
  }
  return buildPiecewiseWarp(points, source.pointData.map.widthPx, source.pointData.map.heightPx);
}

async function boundedRead(path) {
  const bytes = await readFile(path);
  if (!bytes.length || bytes.length > MAX_BYTES)
    throw new Error("Input must be nonempty and at most 1 MiB.");
  return bytes;
}

async function main(args) {
  if (
    ![2, 4].includes(args.length) ||
    args[0] !== "--submission" ||
    (args.length === 4 && args[2] !== "--revision")
  )
    throw new Error(
      'Usage: node scripts/build-piecewise-warp.mjs --submission "submission.json" [--revision "revision.json"]'
    );
  const submission = await boundedRead(args[1]);
  const revision = args.length === 4 ? await boundedRead(args[3]) : undefined;
  process.stdout.write(JSON.stringify(buildWarpFromReview(submission, revision), null, 2) + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : "Could not construct warp."}\n`
    );
    process.exitCode = 1;
  });
}
