import React, { forwardRef } from 'react';
import { ChevronUp, ChevronDown } from 'lucide-react';

// Money input: the ▲▼ buttons and the keyboard arrows add / remove `step`
// (500 by default). Any value can still be typed — unlike a native
// step="500", it never rejects amounts like 7 250 on submit.
// onChange receives an event-like object, so existing `e.target.value`
// handlers keep working.
const AmountInput = forwardRef(function AmountInput(
  { value, onChange, step = 500, min, max, name, disabled, readOnly, className = '', wrapperClassName = '', ...rest },
  ref
) {
  // The buttons never go below 0 unless a min is given; the browser only
  // enforces min/max that the caller actually set.
  const minNum = min === undefined || min === null || min === '' ? 0 : Number(min);
  const maxNum = max === undefined || max === null || max === '' ? Infinity : Number(max);

  const emit = (next) => {
    const str = String(next);
    onChange?.({ target: { value: str, name }, currentTarget: { value: str, name } });
  };

  const bump = (direction) => {
    if (disabled || readOnly) return;
    const current = Number(value) || 0;
    let next = current + direction * Number(step);
    next = Math.min(maxNum, Math.max(minNum, next));
    next = Math.round(next * 100) / 100; // avoid float noise
    emit(next);
  };

  const onKeyDown = (e) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      bump(e.key === 'ArrowUp' ? 1 : -1);
    }
    rest.onKeyDown?.(e);
  };

  const showButtons = !disabled && !readOnly;

  return (
    <div className={`amount-input relative ${wrapperClassName}`}>
      <input
        ref={ref}
        {...rest}
        type="number"
        inputMode="decimal"
        step="any"
        min={min}
        max={max}
        name={name}
        value={value}
        disabled={disabled}
        readOnly={readOnly}
        onChange={e => onChange?.(e)}
        onKeyDown={onKeyDown}
        onWheel={e => e.currentTarget.blur()} // stop the mouse wheel from silently changing amounts
        className={`${className} ${showButtons ? 'pe-9' : ''}`}
      />
      {showButtons && (
        <div className="absolute inset-y-[3px] end-[3px] w-7 flex flex-col overflow-hidden rounded-lg border border-slate-200 bg-white">
          <button
            type="button"
            tabIndex={-1}
            aria-label={`+${step}`}
            title={`+${step}`}
            onClick={() => bump(1)}
            className="flex-1 flex items-center justify-center text-slate-500 hover:bg-emerald-50 hover:text-emerald-700 border-b border-slate-200"
          >
            <ChevronUp className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            tabIndex={-1}
            aria-label={`-${step}`}
            title={`-${step}`}
            onClick={() => bump(-1)}
            className="flex-1 flex items-center justify-center text-slate-500 hover:bg-rose-50 hover:text-rose-700"
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
});

export default AmountInput;
