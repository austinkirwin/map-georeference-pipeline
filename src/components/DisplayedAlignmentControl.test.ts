import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DisplayedAlignmentControl } from "./DisplayedAlignmentControl";

const props = {
  showCandidate: true,
  candidateVisible: true,
  applicableToCurrentPoints: true,
  disabled: false,
  onShowCandidate: () => {},
  onShowWorking: () => {}
};

describe("displayed alignment control", () => {
  it("identifies the AI preview as read-only and explains how to edit it", () => {
    const html = renderToStaticMarkup(createElement(DisplayedAlignmentControl, props));
    expect(html).toContain('class="workspace-draft-selector"');
    expect(html).toContain('aria-label="Displayed alignment"');
    expect(html).toMatch(/aria-pressed="true"[^>]*>AI draft preview/);
    expect(html).toMatch(/aria-pressed="false"[^>]*>Your working points/);
    expect(html).toContain(
      "Read-only AI draft. Add suggestion pins, or apply the revision before editing points."
    );
  });

  it("shows current working points and retains draft warnings", () => {
    const html = renderToStaticMarkup(
      createElement(DisplayedAlignmentControl, {
        ...props,
        showCandidate: false,
        candidateVisible: false,
        draftWarning: "This draft may be stale.",
        disabled: true
      })
    );
    expect(html).toContain("Your working points are unchanged.");
    expect(html).toContain("This draft may be stale.");
    expect(html.match(/disabled=""/g)).toHaveLength(2);
    expect(html).toMatch(/aria-pressed="true"[^>]*disabled=""[^>]*>Your working points/);
  });

  it("explains when submitted points must be restored before applying", () => {
    const html = renderToStaticMarkup(
      createElement(DisplayedAlignmentControl, {
        ...props,
        applicableToCurrentPoints: false
      })
    );
    expect(html).toContain(
      "Read-only AI draft. Add suggestion pins; restore submitted points before applying."
    );
  });

  it("uses distinct callbacks for selecting the displayed alignment", () => {
    const onShowCandidate = vi.fn();
    const onShowWorking = vi.fn();
    const control = DisplayedAlignmentControl({ ...props, onShowCandidate, onShowWorking });
    const [, candidateButton, workingButton] = control.props.children;
    candidateButton.props.onClick();
    workingButton.props.onClick();
    expect(onShowCandidate).toHaveBeenCalledOnce();
    expect(onShowWorking).toHaveBeenCalledOnce();
  });
});
