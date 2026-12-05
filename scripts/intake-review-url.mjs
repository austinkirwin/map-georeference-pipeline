/** Build intake links for the deployed picker, retaining the Pages fallback
 * until an operator configures the Render URL after a successful deployment. */
export function intakeReviewBaseUrl({ owner, repo, pickerUrl, pagesUrl }) {
  const pagesHost = owner.toLowerCase() + ".github.io";
  const fallback =
    "https://" +
    pagesHost +
    (repo.toLowerCase() === pagesHost ? "/" : "/" + encodeURIComponent(repo) + "/");
  const configured = (pickerUrl || "").trim() || (pagesUrl || "").trim();
  try {
    const url = new URL(configured || fallback);
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("invalid URL");
    return { url, fallbackUsed: false };
  } catch {
    return { url: new URL(fallback), fallbackUsed: true };
  }
}

export function intakeReviewUrl(baseUrl, mapId, issueNumber) {
  const url = new URL(baseUrl);
  url.hash = "";
  url.searchParams.set("map", mapId);
  url.searchParams.set("issue", String(issueNumber));
  return url.toString();
}
