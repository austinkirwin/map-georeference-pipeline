import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import type { RevisionFinding } from "./lib/reviewRevision";

const captured = vi.hoisted(() => ({
  view: "overlay",
  toolbar: undefined as unknown,
  selections: [] as ((finding: unknown) => void)[]
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: (initial: unknown) => {
      const [value] = actual.useState(initial);
      return [
        value,
        (next: unknown) => {
          if (initial === "overlay") captured.view = String(next);
        }
      ];
    }
  };
});

vi.mock("./components/ModernMapPane", () => ({
  ModernMapPane: (props: { mapOverlayToolbar: ReactNode }) => {
    captured.toolbar = props.mapOverlayToolbar;
    return props.mapOverlayToolbar;
  }
}));

vi.mock("./components/AiReviewFindings", () => ({
  AiReviewFindings: (props: { onSelect: (finding: unknown) => void }) => {
    captured.selections.push(props.onSelect);
    return null;
  }
}));

function findSideBySide(node: ReactNode): (() => void) | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const result = findSideBySide(child);
      if (result) return result;
    }
  }
  if (!isValidElement(node)) return undefined;
  const element = node as ReactElement<{ children?: ReactNode; onClick?: () => void }>;
  if (element.type === "button" && element.props.children === "Side-by-side")
    return element.props.onClick;
  return findSideBySide(element.props.children);
}

describe("finding navigation view", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps side-by-side selected when either finding list is used", () => {
    captured.view = "overlay";
    captured.selections = [];
    captured.toolbar = undefined;
    vi.stubGlobal("window", { location: { search: "" }, localStorage: { getItem: () => null } });
    renderToStaticMarkup(createElement(App));
    const switchView = findSideBySide(captured.toolbar as ReactNode);
    expect(switchView).toBeTypeOf("function");
    expect(captured.selections).toHaveLength(2);
    switchView!();
    expect(captured.view).toBe("side-by-side");
    const finding: RevisionFinding = { id: "f", text: "Review", target: { kind: "map" } };
    for (const select of captured.selections) {
      select(finding);
      expect(captured.view).toBe("side-by-side");
    }
  });
});
