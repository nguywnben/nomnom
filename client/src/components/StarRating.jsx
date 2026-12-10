import { useState } from 'react';
import Icon from './Icon.jsx';
import clsx from 'clsx';

// Read-only ratings render as a single labelled image (stars are decorative
// spans, not disabled buttons without names). Interactive ratings are real
// buttons named "N sao" so every control has an accessible name.
export default function StarRating({
  value = 0,
  onChange,
  size = 16,
  readOnly = !onChange,
  allowClear = true,
  className,
}) {
  const [hover, setHover] = useState(0);
  const display = hover || value;

  const handleClick = (n) => {
    if (!onChange || readOnly) return;
    if (allowClear && value === n) {
      onChange(0);
    } else {
      onChange(n);
    }
  };

  if (readOnly) {
    return (
      <div
        role="img"
        aria-label={`Đánh giá ${value} trên 5 sao`}
        className={clsx('inline-flex items-center gap-0.5', className)}
      >
        {[1, 2, 3, 4, 5].map((n) => (
          <span
            key={n}
            aria-hidden="true"
            className={clsx('p-0.5 -m-0.5', display >= n ? 'text-ink' : 'text-muted')}
          >
            <Icon name={display >= n ? 'starFilled' : 'star'} size={size} />
          </span>
        ))}
      </div>
    );
  }

  return (
    <div className={clsx('inline-flex items-center gap-0.5', className)}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          aria-label={`${n} sao`}
          onMouseEnter={() => setHover(n)}
          onMouseLeave={() => setHover(0)}
          onClick={() => handleClick(n)}
          title={value === n ? 'Nhấp để hủy đánh giá' : undefined}
          className={clsx(
            'grid min-h-6 min-w-6 cursor-pointer place-items-center p-0.5 -m-0.5 transition-transform active:scale-90',
            display >= n ? 'text-ink' : 'text-muted',
          )}
        >
          <Icon name={display >= n ? 'starFilled' : 'star'} size={size} />
        </button>
      ))}
    </div>
  );
}
