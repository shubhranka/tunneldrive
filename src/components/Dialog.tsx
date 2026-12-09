import { useEffect, useId, useRef, type ReactNode } from "react";
import styles from "./Dialog.module.css";

type Props = { title: string; onClose: () => void; children: ReactNode };

/** A modal with a title; Esc or a click outside closes it. */
export function Dialog({ title, onClose, children }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();

  // Keep focus on a field that asked for it (autoFocus).
  useEffect(() => {
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus();
  }, []);

  return (
    <div className={styles.backdrop} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={styles.dialog}
        onKeyDown={(e) => e.key === "Escape" && onClose()}
      >
        <h2 id={titleId} className={styles.title}>
          {title}
        </h2>
        {children}
      </div>
    </div>
  );
}

export { styles as dialogStyles };
