import type maplibregl from "maplibre-gl";

/** Export the rendered viewport, not a georeferenced or editable raster. */
export async function createOverlaySnapshot(
  map: maplibregl.Map,
  container: HTMLElement,
  overlayLayerId: string,
  overlaySourceId: string
): Promise<Blob> {
  assertReady(map, overlayLayerId, overlaySourceId);
  const camera = currentCamera(map);

  // Attribution controls are HTML, not part of the WebGL canvas. Read the
  // current control text even when the control is collapsed, then render it.
  const attributionControl = container.querySelector(".maplibregl-ctrl-attrib-inner");
  const attribution = attributionControl?.textContent?.replace(/\s+/g, " ").trim();
  if (!attribution) {
    throw new Error(
      "Map attribution is unavailable. Wait for the reference map to load and retry."
    );
  }
  if (attribution.length > 10000) {
    throw new Error("Map attribution is too long to include in the image.");
  }
  if (/[?&](?:api[_-]?key|access[_-]?token|token|secret|signature|password)=/i.test(attribution)) {
    throw new Error(
      "Map attribution appears to contain credentials and cannot be included safely."
    );
  }
  const urls = Array.from(attributionControl?.querySelectorAll("a[href]") ?? []).map((anchor) =>
    cleanAttributionUrl(anchor.getAttribute("href") ?? "", document.baseURI)
  );
  if (urls.some((url) => url === undefined)) {
    throw new Error("A map attribution link could not be safely included in the image.");
  }
  const attributionUrls = [...new Set(urls)].join(" | ");

  // Wait for a fresh render after a mode/opacity change. This is bounded so a
  // removed map or lost WebGL context cannot leave the button stuck forever.
  await waitForRender(map);
  assertReady(map, overlayLayerId, overlaySourceId);
  if (currentCamera(map) !== camera) {
    throw new Error("The map view changed during capture. Wait for it to settle and retry.");
  }
  const mapCanvas = map.getCanvas();
  if (!mapCanvas.width || !mapCanvas.height) {
    throw new Error("The map has no visible image to download.");
  }

  const canvas = document.createElement("canvas");
  canvas.width = mapCanvas.width;
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Your browser could not prepare the image.");
  }
  const fontSize = Math.max(12, Math.min(24, Math.round(canvas.width / 70)));
  const padding = Math.max(8, Math.round(fontSize * 0.8));
  const lineHeight = Math.ceil(fontSize * 1.4);
  context.font = `${fontSize}px sans-serif`;
  const lines = wrapText(
    "Provisional overlay preview | Green: fit points | Orange: independent checks | MapLibre | " +
      attribution +
      (attributionUrls ? " | " + attributionUrls : ""),
    Math.max(1, canvas.width - padding * 2),
    (text) => context.measureText(text).width
  );
  canvas.height = mapCanvas.height + padding * 2 + lines.length * lineHeight;
  context.drawImage(mapCanvas, 0, 0);
  context.fillStyle = "#ffffff";
  context.fillRect(0, mapCanvas.height, canvas.width, canvas.height - mapCanvas.height);
  context.fillStyle = "#142f2d";
  context.font = `${fontSize}px sans-serif`;
  context.textBaseline = "top";
  lines.forEach((line, index) => {
    context.fillText(line, padding, mapCanvas.height + padding + index * lineHeight);
  });
  return await new Promise<Blob>((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("The browser could not encode the PNG image."));
      }, "image/png");
    } catch {
      reject(new Error("The map provider or browser blocked image download."));
    }
  });
}

function assertReady(map: maplibregl.Map, layerId: string, sourceId: string): void {
  if (
    !map.loaded() ||
    !map.areTilesLoaded() ||
    map.isMoving() ||
    !map.getLayer(layerId) ||
    !map.getSource(sourceId) ||
    !map.isSourceLoaded(sourceId)
  ) {
    throw new Error(
      "Wait for the maps and overlay to finish loading and moving before downloading."
    );
  }
}

function currentCamera(map: maplibregl.Map): string {
  const center = map.getCenter();
  const canvas = map.getCanvas();
  return JSON.stringify([
    center.lng,
    center.lat,
    map.getZoom(),
    map.getBearing(),
    map.getPitch(),
    canvas.width,
    canvas.height
  ]);
}

/** Only include public-looking attribution URLs, with userinfo and query secrets excluded. */
export function cleanAttributionUrl(value: string, baseUrl: string): string | undefined {
  try {
    const url = new URL(value, baseUrl);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      /(?:token|api[_-]?key|secret|password|credential|signature)/i.test(url.pathname)
    ) {
      return undefined;
    }
    url.search = "";
    url.hash = "";
    return url.href;
  } catch {
    return undefined;
  }
}

function waitForRender(map: maplibregl.Map): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      map.off("render", rendered);
      reject(new Error("The map did not finish rendering. Please try again."));
    }, 8000);
    function rendered() {
      window.clearTimeout(timer);
      resolve();
    }
    map.once("render", rendered);
    map.triggerRepaint();
  });
}

export function wrapText(
  text: string,
  width: number,
  measure: (value: string) => number
): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.trim().split(/\s+/)) {
    let remainder = word;
    if (line && measure(line + " " + remainder) <= width) {
      line += " " + remainder;
      continue;
    }
    if (line) {
      lines.push(line);
      line = "";
    }
    while (remainder && measure(remainder) > width) {
      let end = 1;
      while (end < remainder.length && measure(remainder.slice(0, end + 1)) <= width) end += 1;
      lines.push(remainder.slice(0, end));
      remainder = remainder.slice(end);
    }
    line = remainder;
  }
  if (line) lines.push(line);
  return lines;
}
