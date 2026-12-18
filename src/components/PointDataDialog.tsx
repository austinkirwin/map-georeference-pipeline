import { useRef, type ReactNode } from "react";
import "./PointDataDialog.css";

interface PointDataDialogProps {
  children: ReactNode;
}

/** Keep the review controls mounted while the dialog is closed so drafts and
 * in-progress submissions are not discarded when the reviewer closes it. */
export function PointDataDialog({ children }: PointDataDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  function openDialog() {
    dialogRef.current?.showModal();
  }

  function closeDialog() {
    dialogRef.current?.close();
  }

  return (
    <div className="point-data-dialog-launcher">
      <button
        ref={buttonRef}
        className="primary-button"
        type="button"
        onClick={openDialog}
        aria-haspopup="dialog"
        title="Open submission and download options"
      >
        Submit
      </button>
      <dialog
        ref={dialogRef}
        className="point-data-dialog"
        aria-label="Share point data"
        onClose={() => buttonRef.current?.focus()}
      >
        <div className="point-data-dialog-close-row">
          <button
            className="text-button"
            type="button"
            onClick={closeDialog}
            aria-label="Close share point data"
          >
            Close
          </button>
        </div>
        {children}
      </dialog>
    </div>
  );
}
