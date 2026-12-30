import { useRef, type ReactNode } from "react";
import "./PointDataDialog.css";

interface PointDataDialogProps {
  children: ReactNode;
  busy?: boolean;
}

/** Keep the review controls mounted while the dialog is closed so drafts and
 * in-progress submissions are not discarded when the reviewer closes it. */
export function PointDataDialog({ children, busy = false }: PointDataDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const returnFocusRef = useRef<HTMLButtonElement | null>(null);

  function openDialog(button: HTMLButtonElement, focusApproval = false) {
    returnFocusRef.current = button;
    dialogRef.current?.showModal();
    if (focusApproval) {
      const target =
        dialogRef.current?.querySelector<HTMLElement>("[data-approve-action]:not(:disabled)") ??
        dialogRef.current?.querySelector<HTMLElement>("[data-approve-heading]");
      target?.focus();
    }
  }

  function closeDialog() {
    if (!busy) dialogRef.current?.close();
  }

  return (
    <div className="point-data-dialog-launcher">
      <button
        className="primary-button"
        type="button"
        onClick={(event) => openDialog(event.currentTarget)}
        aria-haspopup="dialog"
        title="Open submission and download options"
      >
        Submit
      </button>
      <button
        className="primary-button"
        type="button"
        onClick={(event) => openDialog(event.currentTarget, true)}
        aria-haspopup="dialog"
        title="Open the human approval action"
      >
        Done / Approve
      </button>
      <dialog
        ref={dialogRef}
        className="point-data-dialog"
        aria-label="Share point data"
        onCancel={(event) => {
          if (busy) event.preventDefault();
        }}
        onClose={() => returnFocusRef.current?.focus()}
      >
        <div className="point-data-dialog-close-row">
          <button
            className="text-button"
            type="button"
            onClick={closeDialog}
            disabled={busy}
            aria-label="Close share point data"
          >
            Close
          </button>
        </div>
        {busy ? <p role="status">Saving approval. Please wait for confirmation.</p> : null}
        {children}
      </dialog>
    </div>
  );
}
