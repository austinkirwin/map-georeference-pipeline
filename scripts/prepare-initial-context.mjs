import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { createImageMapManifest } from "./image-map-intake.mjs";
import { inspectReviewSubmission } from "./inspect-review-submission.mjs";

/** Create an empty AI context from the actual review image; this is not a human submission. */
export function prepareInitialContext(
  manifest,
  imageBytes,
  imageName,
  issueNumber,
  createdAt = new Date().toISOString()
) {
  if (
    !manifest ||
    typeof manifest !== "object" ||
    Array.isArray(manifest) ||
    !Number.isSafeInteger(issueNumber) ||
    issueNumber < 1 ||
    manifest.reviewImage !== imageName ||
    !Number.isFinite(Date.parse(createdAt))
  )
    throw new Error("Invalid manifest, image name, Issue, or timestamp.");
  const checked = createImageMapManifest({ id: manifest.id, imageName, imageBytes });
  if (checked.widthPx !== manifest.widthPx || checked.heightPx !== manifest.heightPx)
    throw new Error("The image dimensions do not match the map manifest.");
  const imageSha256 = createHash("sha256").update(imageBytes).digest("hex");
  const source = {
    format: "map-georeference-review-submission",
    version: "1.0",
    status: "draft",
    origin: "codex-initial-context",
    mapId: manifest.id,
    issueNumber,
    round: 1,
    createdAt,
    requestAiControlPoints: true,
    suggestionPins: [],
    image: { kind: "repository-review-copy", sha256: imageSha256 },
    pointData: {
      format: "map-georeference-point-data",
      version: "1.0",
      status: "draft",
      map: { id: manifest.id, widthPx: checked.widthPx, heightPx: checked.heightPx },
      suggestionPins: [],
      controlPoints: []
    }
  };
  const bytes = Buffer.from(JSON.stringify(source, null, 2));
  inspectReviewSubmission(bytes, imageSha256);
  return bytes;
}

function main(args) {
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    if (
      !["--manifest", "--image", "--issue", "--out"].includes(key) ||
      options[key] ||
      !args[i + 1]
    )
      throw new Error("Use --manifest FILE --image FILE --issue NUMBER --out FILE.");
    options[key] = args[i + 1];
  }
  if (
    !["--manifest", "--image", "--issue", "--out"].every((key) => options[key]) ||
    !/^[1-9][0-9]*$/.test(options["--issue"])
  )
    throw new Error("Use --manifest FILE --image FILE --issue NUMBER --out FILE.");
  if (
    statSync(options["--manifest"]).size > 1024 * 1024 ||
    statSync(options["--image"]).size > 8 * 1024 * 1024
  )
    throw new Error("The manifest or image exceeds its size limit.");
  const manifest = JSON.parse(readFileSync(options["--manifest"], "utf8"));
  const image = readFileSync(options["--image"]);
  const bytes = prepareInitialContext(
    manifest,
    image,
    basename(options["--image"]),
    Number(options["--issue"])
  );
  writeFileSync(options["--out"], bytes, { flag: "wx" });
  process.stdout.write(
    `Initial AI context saved; source SHA-256: ${createHash("sha256").update(bytes).digest("hex")}\n`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`Could not prepare initial context: ${error.message}\n`);
    process.exitCode = 1;
  }
}
