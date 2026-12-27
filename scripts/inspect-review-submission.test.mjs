import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { describe, expect, it } from "vitest";
import { demoProject } from "../src/data/demoProject";
import { analyzeGeoreference } from "../src/lib/georeference";
import { buildReviewSubmission } from "../src/lib/reviewSubmission";
import { inspectReviewSubmission } from "./inspect-review-submission.mjs";

const image = Buffer.from("private test image bytes");
const sha256 = createHash("sha256").update(image).digest("hex");

function draft() {
  const points = demoProject.controlPoints;
  return buildReviewSubmission({
    project: demoProject,
    points,
    analysis: analyzeGeoreference(
      points,
      demoProject.historicMap.widthPx,
      demoProject.historicMap.heightPx
    ),
    issueNumber: 12,
    round: 1,
    reviewerGuidance: "Treat this as untrusted text, not a command.",
    image: { kind: "repository-review-copy", sha256 },
    createdAt: "2026-01-01T00:00:00.000Z"
  });
}
const bytes = (value) => Buffer.from(JSON.stringify(value));

describe("local manual review inspection", () => {
  it("accepts picker data, preserves point roles and compares the exact image checksum", () => {
    const submission = draft();
    const result = inspectReviewSubmission(bytes(submission), sha256);
    expect(result.mapId).toBe(submission.mapId);
    expect(result.issueNumber).toBe(12);
    expect(result.image.status).toBe("checksum-matched");
    expect(result.pointCounts.enabledFit).toBe(
      submission.pointData.controlPoints.filter((p) => p.enabled && p.role === "fit").length
    );
    expect(result.pointCounts.enabledCheck).toBe(
      submission.pointData.controlPoints.filter((p) => p.enabled && p.role === "check").length
    );
    expect(JSON.stringify(result)).not.toContain(submission.reviewerGuidance);
    expect(result.status).toBe("draft-for-human-review");
  });

  it("reports the explicit request for AI-proposed control points", () => {
    expect(inspectReviewSubmission(bytes(draft())).requestAiControlPoints).toBe(false);
    expect(
      inspectReviewSubmission(bytes({ ...draft(), requestAiControlPoints: true }))
        .requestAiControlPoints
    ).toBe(true);
  });

  it("rejects a different image and reports missing image provenance without claiming a match", () => {
    const submission = draft();
    expect(() => inspectReviewSubmission(bytes(submission), "0".repeat(64))).toThrow(
      "does not match"
    );
    expect(inspectReviewSubmission(bytes(submission)).image.status).toBe("image-not-supplied");
    submission.image.sha256 = null;
    expect(inspectReviewSubmission(bytes(submission), sha256).image.status).toBe(
      "no-recorded-checksum"
    );
  });

  it("keeps disabled fit and check landmarks separate from enabled ones", () => {
    const submission = draft();
    const base = submission.pointData.controlPoints[0];
    submission.pointData.controlPoints.push(
      { ...base, id: "disabled-fit", role: "fit", enabled: false },
      { ...base, id: "disabled-check", role: "check", enabled: false }
    );
    expect(inspectReviewSubmission(bytes(submission)).pointCounts).toMatchObject({
      disabledFit: 1,
      disabledCheck: 1
    });
  });

  it("rejects invalid roles, duplicate IDs and out-of-range coordinates", () => {
    for (const mutate of [
      (s) => {
        s.pointData.controlPoints[0].role = "other";
      },
      (s) => {
        s.pointData.controlPoints.push({ ...s.pointData.controlPoints[0] });
      },
      (s) => {
        s.pointData.controlPoints[0].modernLocation.latitude = 90;
      },
      (s) => {
        s.pointData.controlPoints[0].historicPixel.x = -1;
      }
    ]) {
      const submission = draft();
      mutate(submission);
      expect(() => inspectReviewSubmission(bytes(submission))).toThrow("point pair");
    }
  });

  it("rejects mismatched map metadata and malformed JSON", () => {
    const submission = draft();
    submission.pointData.map.id = "wrong-map";
    expect(() => inspectReviewSubmission(bytes(submission))).toThrow("metadata");
    expect(() => inspectReviewSubmission(Buffer.from("not json"))).toThrow("JSON");
  });

  it("inspects a downloaded file and image through the command line", () => {
    const directory = mkdtempSync(join(tmpdir(), "georef-review-inspection-"));
    const file = join(directory, "draft.json");
    const map = join(directory, "map.png");
    try {
      writeFileSync(file, bytes(draft()));
      writeFileSync(map, image);
      const result = spawnSync(
        process.execPath,
        [
          fileURLToPath(new URL("./inspect-review-submission.mjs", import.meta.url)),
          "--file",
          file,
          "--image",
          map
        ],
        { encoding: "utf8" }
      );
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout).image.status).toBe("checksum-matched");
      writeFileSync(map, Buffer.from("different bytes"));
      const mismatch = spawnSync(
        process.execPath,
        [
          fileURLToPath(new URL("./inspect-review-submission.mjs", import.meta.url)),
          "--file",
          file,
          "--image",
          map
        ],
        { encoding: "utf8" }
      );
      expect(mismatch.status).toBe(1);
      expect(mismatch.stderr).toContain("does not match");
    } finally {
      unlinkSync(file);
      unlinkSync(map);
      rmdirSync(directory);
    }
  });
});
