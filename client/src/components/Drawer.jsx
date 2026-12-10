import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import Icon from './Icon.jsx';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock.js';

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Responsive drawer with three sides:
//   • side="right" — bottom-sheet on mobile, right-anchored slide-in on desktop
//   • side="left"  — slides in from the left on every viewport (hamburger drawer)
//   • side="bottom"— always bottom-sheet
//
// Mobile bottom sheets use rounded-t-xxl (24px) + grab handle + safe-area pad.
//
// Accessibility (mirrors Modal): role="dialog" + aria-modal, Escape closes,
// focus trap while open, initial focus inside the panel, and focus restored
// to the invoking element on close. Labels are Vietnamese like the rest of
// the UI.
export default function Drawer({
  open,
  onClose,
  title,
  side = 'right',
  width = 'md',
  children,
  footer,
}) {
  useBodyScrollLock(open);
  const panelRef = useRef(null);
  const restoreFocusRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const titleId = `${useId().replace(/:/g, '')}-drawer-title`;

  useEffect(() => {
    if (!open) return undefined;
    restoreFocusRef.current = document.activeElement;
    return () => {
      restoreFocusRef.current?.focus?.();
      restoreFocusRef.current = null;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const panel = panelRef.current;
    if (!panel) return undefined;

    if (!panel.contains(document.activeElement)) {
      const autoEl = panel.querySelector('[autofocus]:not([disabled])');
      (autoEl || panel)?.focus?.();
    }

    const onKey = (e) => {
      if (e.key === 'Escape') {
        onCloseRef.current?.();
        return;
      }
      if (e.key !== 'Tab') return;
      const focusables = Array.from(panel.querySelectorAll(FOCUSABLE)).filter(
        (el) => el.offsetParent !== null || el === document.activeElement,
      );
      if (focusables.length === 0) {
        e.preventDefault();
        panel.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === panel)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!open) return null;

  const dialogProps = {
    ref: panelRef,
    role: 'dialog',
    'aria-modal': 'true',
    'aria-labelledby': titleId,
    tabIndex: -1,
  };

  let content;

  // ---- side="left" — left-anchored on every viewport
  if (side === 'left') {
    content = (
      <div className="fixed inset-0 z-50 flex">
        <aside
          {...dialogProps}
          className={clsx(
            'flex h-full max-w-[88vw] flex-col border-r border-hairline-strong bg-surface-card slide-in-left',
            width === 'sm' && 'w-[280px]',
            width === 'md' && 'w-[300px]',
            width === 'lg' && 'w-[340px]',
          )}
        >
          <DrawerHeader title={title} titleId={titleId} onClose={onClose} />
          <div className="flex-1 overflow-y-auto">{children}</div>
          {footer && <footer className="border-t border-hairline px-lg py-base">{footer}</footer>}
        </aside>
        <button
          type="button"
          aria-label="Đóng"
          onClick={onClose}
          className="flex-1 bg-ink/30 backdrop-blur-[1px] fade-in"
        />
      </div>
    );
  } else if (side === 'bottom') {
    // ---- side="bottom" — always bottom-sheet
    content = (
      <div className="fixed inset-0 z-50 flex flex-col">
        <button
          type="button"
          aria-label="Đóng"
          onClick={onClose}
          className="flex-1 bg-ink/30 backdrop-blur-[1px] fade-in"
        />
        <aside
          {...dialogProps}
          className="max-h-[88vh] w-full overflow-hidden rounded-t-xxl border-t border-hairline-strong bg-surface-card slide-in-up"
        >
          <div className="flex justify-center pt-2">
            <div className="h-1 w-10 rounded-pill bg-hairline-strong" />
          </div>
          <DrawerHeader title={title} titleId={titleId} onClose={onClose} />
          <div className="overflow-y-auto">{children}</div>
          {footer && <footer className="border-t border-hairline px-lg py-base">{footer}</footer>}
          <div className="pb-safe" />
        </aside>
      </div>
    );
  } else {
    // ---- side="right" — bottom sheet on mobile, right-drawer on desktop
    content = (
      <div className="fixed inset-0 z-50 flex flex-col md:flex-row md:items-stretch md:justify-end">
        <button
          type="button"
          aria-label="Đóng"
          onClick={onClose}
          className="flex-1 bg-ink/30 backdrop-blur-[1px] fade-in md:flex-1"
        />
        <aside
          {...dialogProps}
          className={clsx(
            'flex w-full flex-col overflow-hidden bg-surface-card',
            // Mobile: bottom sheet
            'max-h-[88vh] rounded-t-xxl border-t border-hairline-strong slide-in-up',
            // Desktop: right slide
            'md:max-h-none md:h-full md:rounded-none md:border-l md:border-t-0 md:slide-in-right',
            width === 'sm' && 'md:w-[360px]',
            width === 'md' && 'md:w-[440px]',
            width === 'lg' && 'md:w-[560px]',
          )}
        >
          <div className="flex justify-center pt-2 md:hidden">
            <div className="h-1 w-10 rounded-pill bg-hairline-strong" />
          </div>
          <DrawerHeader title={title} titleId={titleId} onClose={onClose} />
          <div className="flex-1 overflow-y-auto">{children}</div>
          {footer && (
            <footer className="border-t border-hairline px-lg py-base pb-safe md:pb-base">{footer}</footer>
          )}
        </aside>
      </div>
    );
  }

  return typeof document !== 'undefined'
    ? createPortal(content, document.body)
    : content;
}

function DrawerHeader({ title, titleId, onClose }) {
  return (
    <header className="flex items-center justify-between border-b border-hairline px-lg py-base">
      <h2 id={titleId} className="text-display-sm text-ink">{title}</h2>
      <button
        type="button"
        onClick={onClose}
        className="grid h-11 w-11 place-items-center rounded-md text-body hover:bg-canvas-soft hover:text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-primary md:h-9 md:w-9"
        aria-label="Đóng"
      >
        <Icon name="close" size={18} />
      </button>
    </header>
  );
}
