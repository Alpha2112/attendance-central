'use client';

import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, X, Check } from 'lucide-react';

/**
 * Chip-summary dropdown multi-select for device codes. Works on a comma-separated
 * string value so callers stay simple (the backend splits the CSV into an array
 * and the dispatcher matches string|array alike). Shared by the integration
 * edit drawer and the guided setup wizard.
 */
export function DeviceMultiSelect({
  devices,
  value,
  onChange,
}: {
  devices: Array<{ code: string; name: string }>;
  value: string;
  onChange: (csv: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [dropUp, setDropUp] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const selected = value
    ? value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  const setSelected = (codes: string[]) => onChange(codes.join(','));
  const toggle = (code: string) =>
    setSelected(selected.includes(code) ? selected.filter((c) => c !== code) : [...selected, code]);
  const unknownSelected = selected.filter((c) => !devices.some((d) => d.code === c));

  const q = query.trim().toLowerCase();
  const shown = q
    ? devices.filter((d) => d.code.toLowerCase().includes(q) || d.name.toLowerCase().includes(q))
    : devices;
  const selectAllShown = () =>
    setSelected(Array.from(new Set([...selected, ...shown.map((d) => d.code)])));

  const openMenu = () => {
    if (!open && ref.current) {
      const r = ref.current.getBoundingClientRect();
      setDropUp(window.innerHeight - r.bottom < 320);
    }
    setOpen((o) => !o);
  };

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={openMenu}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="flex min-h-9 w-full items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 text-sm"
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-left">
          {selected.length === 0 ? (
            <span className="text-muted-foreground">All devices</span>
          ) : (
            <>
              {selected.slice(0, 3).map((c) => (
                <span
                  key={c}
                  className="inline-flex items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 font-mono text-[11px] text-primary"
                >
                  {c}
                  <X
                    className="h-2.5 w-2.5 cursor-pointer hover:text-danger-500"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggle(c);
                    }}
                  />
                </span>
              ))}
              {selected.length > 3 && (
                <span className="text-[11px] text-muted-foreground">
                  +{selected.length - 3} more
                </span>
              )}
            </>
          )}
        </div>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {open && (
        <div
          className={`absolute z-50 w-full rounded-md border border-border bg-popover text-popover-foreground shadow-lg ${
            dropUp ? 'bottom-full mb-1' : 'top-full mt-1'
          }`}
        >
          <div className="border-b border-border p-1.5">
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search devices…"
              className="h-7 w-full rounded border border-input bg-background px-2 text-[11px] focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </div>
          <div className="flex items-center justify-between border-b border-border px-2 py-1.5 text-[10px] text-muted-foreground">
            <span>
              {selected.length} selected{q ? ` · ${shown.length} shown` : ''}
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                className="font-medium hover:text-foreground"
                onClick={selectAllShown}
              >
                {q ? 'Select shown' : 'Select all'}
              </button>
              <button
                type="button"
                className="font-medium hover:text-foreground"
                onClick={() => setSelected([])}
              >
                Clear
              </button>
            </div>
          </div>
          <div className="max-h-56 overflow-auto py-1">
            {devices.length === 0 && unknownSelected.length === 0 ? (
              <div className="p-2 text-[11px] text-muted-foreground">No devices registered.</div>
            ) : shown.length === 0 &&
              unknownSelected.filter((c) => c.toLowerCase().includes(q)).length === 0 ? (
              <div className="p-2 text-[11px] text-muted-foreground">
                No devices match &ldquo;{query}&rdquo;.
              </div>
            ) : (
              <>
                {unknownSelected
                  .filter((c) => !q || c.toLowerCase().includes(q))
                  .map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => toggle(c)}
                      className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-[11px] hover:bg-accent"
                    >
                      <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border border-primary bg-primary text-primary-foreground">
                        <Check className="h-2.5 w-2.5" />
                      </span>
                      <span className="font-mono text-foreground">{c}</span>
                      <span className="text-muted-foreground">(not in fleet)</span>
                    </button>
                  ))}
                {shown.map((d) => {
                  const on = selected.includes(d.code);
                  return (
                    <button
                      key={d.code}
                      type="button"
                      onClick={() => toggle(d.code)}
                      className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-[11px] hover:bg-accent"
                    >
                      <span
                        className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${
                          on ? 'border-primary bg-primary text-primary-foreground' : 'border-input'
                        }`}
                      >
                        {on && <Check className="h-2.5 w-2.5" />}
                      </span>
                      <span className="font-mono text-foreground">{d.code}</span>
                      {d.name && <span className="truncate text-muted-foreground">{d.name}</span>}
                    </button>
                  );
                })}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
