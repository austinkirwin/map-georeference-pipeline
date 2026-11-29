import { describe, expect, it } from "vitest";
import { demoProject } from "../data/demoProject";
import { analyzeGeoreference } from "./georeference";
import { buildPointDataExport } from "./pointDataExport";

describe("point-data download", () => {
  it("preserves both sides, fit/check roles, disabled points, and provisional QA", () => {
    const points = demoProject.controlPoints.map((point, index) => ({
      ...point,
      enabled: index !== 1
    }));
    const analysis = analyzeGeoreference(points, 4000, 3000);
    const data = buildPointDataExport(demoProject, points, analysis, "2026-01-01T00:00:00Z");

    expect(data.exportedAt).toBe("2026-01-01T00:00:00Z");
    expect(data.status).toBe("draft");
    expect(data.map.widthPx).toBe(4000);
    expect(data.map.heightPx).toBe(3000);
    expect(data.controlPoints).toHaveLength(points.length);
    expect(data.controlPoints[1].enabled).toBe(false);
    expect(data.controlPoints[5].role).toBe("check");
    expect(data.controlPoints[0].historicPixel).toEqual(points[0].historicPixel);
    expect(data.controlPoints[0].modernLocation).toEqual(points[0].modernLocation);
    expect(data.controlPoints[0].reviewerNote).toBe(points[0].reviewerNote);
    expect(data.provisionalAnalysis.transform?.targetCrs).toBe("EPSG:3857");
    expect(data.provisionalAnalysis.transform?.parameters).toEqual(analysis.transform?.parameters);
    expect(data.provisionalAnalysis.residualMetersByPointId).toEqual(
      analysis.residualMetersByPointId
    );
    expect(data.provisionalAnalysis.warnings).toEqual(analysis.warnings);
  });

  it("omits runtime image links and source URLs and redacts links or credentials in free text", () => {
    const project = {
      ...demoProject,
      historicMap: {
        ...demoProject.historicMap,
        rawImageUrl: "blob:https://example.com/private-image",
        source: {
          ...demoProject.historicMap.source,
          url: "https://example.com/source?token=secret-value",
          locator: "See https://example.com/file?key=hidden"
        }
      }
    };
    const points = [
      {
        ...demoProject.controlPoints[0],
        reviewerNote:
          "token=private-value from blob:https://example.com/private-image data:image/png;base64,secretpixels Bearer secret-token"
      }
    ];
    const analysis = analyzeGeoreference(points, 4000, 3000);
    const data = buildPointDataExport(project, points, analysis, "2026-01-01T00:00:00Z");
    const serialized = JSON.stringify(data);
    expect(serialized).not.toContain("blob:");
    expect(serialized).not.toContain("https://example.com");
    expect(serialized).not.toContain("secret-value");
    expect(serialized).not.toContain("private-value");
    expect(serialized).not.toContain("secretpixels");
    expect(serialized).not.toContain("secret-token");
    expect(data.controlPoints[0].reviewerNote).toContain("[redacted]");
    expect(data.provisionalAnalysis.transform).toBeNull();
  });
});
