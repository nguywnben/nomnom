import { useId, useRef } from 'react';
import clsx from 'clsx';

// Tabs với điều hướng bàn phím chuẩn WAI-ARIA:
//   • Mũi tên ←/→ (hoặc ↑/↓) di chuyển focus và kích hoạt tab.
//   • Home/End tới tab đầu/cuối.
//   • Roving tabindex: chỉ tab đang chọn nằm trong luồng Tab.
//
// Panel wiring: a tab only advertises `aria-controls` when its panel is
// declared — either per item (`panelId`) or for the whole tablist via
// `idPrefix`, which follows the `${idPrefix}-panel-${value}` convention
// (render matching <TabPanel>s). Without a declared panel, no
// `aria-controls` is emitted, so the reference can never dangle to a
// missing element. Tab IDs are namespaced by `idPrefix` or a generated
// `useId` prefix so pages with several tablists never duplicate IDs.
export default function Tabs({ items, value, onChange, className, size = 'sm', idPrefix }) {
  const refs = useRef([]);
  const generatedPrefix = useId().replace(/:/g, '');
  const prefix = idPrefix ?? `tabs-${generatedPrefix}`;
  const isSm = size === 'sm';

  const moveFocus = (from, delta) => {
    const next = (from + delta + items.length) % items.length;
    refs.current[next]?.focus();
    onChange?.(items[next]?.value);
  };

  const onKeyDown = (e, index) => {
    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        e.preventDefault();
        moveFocus(index, 1);
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        e.preventDefault();
        moveFocus(index, -1);
        break;
      case 'Home':
        e.preventDefault();
        refs.current[0]?.focus();
        onChange?.(items[0]?.value);
        break;
      case 'End':
        e.preventDefault();
        refs.current[items.length - 1]?.focus();
        onChange?.(items[items.length - 1]?.value);
        break;
      default:
        break;
    }
  };

  return (
    <div
      role="tablist"
      aria-orientation="horizontal"
      className={clsx(
        'inline-flex w-fit max-w-full items-center rounded-md border border-hairline-strong bg-surface-card',
        isSm ? 'h-9 gap-0.5 p-0.5' : 'gap-1 p-1',
        className,
      )}
    >
      {items.map((it, index) => {
        const active = value === it.value;
        const panelId = it.panelId ?? (idPrefix ? `${idPrefix}-panel-${it.value}` : undefined);
        return (
          <button
            key={it.value}
            ref={(el) => { refs.current[index] = el; }}
            type="button"
            role="tab"
            id={`${prefix}-tab-${it.value}`}
            aria-selected={active}
            aria-controls={panelId}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange?.(it.value)}
            onKeyDown={(e) => onKeyDown(e, index)}
            className={clsx(
              'rounded-sm transition-colors',
              isSm ? 'h-full px-2.5 text-caption font-medium' : 'h-8 px-sm text-button',
              active ? 'bg-primary text-on-primary' : 'text-ink hover:bg-canvas-soft',
            )}
          >
            {it.label}
          </button>
        );
      })}
    </div>
  );
}

// Matching panel for a tab declared with `idPrefix` (or an explicit
// `panelId`). Render every panel and toggle `hidden` instead of
// unmounting inactive panels, so `aria-controls` always resolves.
// `labelledBy` is the tab id: `${idPrefix}-tab-${value}`.
export function TabPanel({ id, labelledBy, hidden = false, className, children }) {
  return (
    <div
      id={id}
      role="tabpanel"
      aria-labelledby={labelledBy}
      hidden={hidden}
      tabIndex={0}
      className={className}
    >
      {children}
    </div>
  );
}
