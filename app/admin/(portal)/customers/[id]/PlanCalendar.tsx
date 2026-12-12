'use client';

import { useState, useTransition } from 'react';
import type { ActionResult } from '@/lib/admin/actions';
import { cn } from '@/lib/utils';
import { dayLabel } from '@/lib/admin/day-label';
import { staffMoveDelivery, staffSaveMealCredit, staffSkipDelivery } from '../actions';

export type CalendarMeal = {
  id: string;
  date: string; // YYYY-MM-DD
  slot: 'lunch' | 'dinner';
  status: string;
  makeUp: boolean;
  credited: boolean;
  extras: string[]; // e.g. "1× ABC Juice"
};

const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

// Dates are plain calendar days, so do all maths in UTC to avoid timezone drift.
const asDate = (d: string) => new Date(`${d}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);

function monthsBetween(from: string, to: string) {
  const out: Date[] = [];
  const end = asDate(to);
  for (let m = new Date(Date.UTC(asDate(from).getUTCFullYear(), asDate(from).getUTCMonth(), 1));
    m <= end; m = new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + 1, 1))) out.push(m);
  return out;
}

export function PlanCalendar({ meals, closed, saturdaysOff, today, canWrite }: {
  meals: CalendarMeal[]; closed: string[]; saturdaysOff: boolean; today: string; canWrite: boolean;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const [dragOver, setDragOver] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();

  if (meals.length === 0) return null;
  const closedSet = new Set(closed);
  const byDate = new Map<string, CalendarMeal[]>();
  meals.forEach((m) => byDate.set(m.date, [...(byDate.get(m.date) ?? []), m]));
  const dates = meals.map((m) => m.date).sort();
  const months = monthsBetween(dates[0] < today ? dates[0] : today, dates[dates.length - 1]);
  const sel = meals.find((m) => m.id === selected) ?? null;

  const movable = (m: CalendarMeal) => canWrite && (m.status === 'scheduled' || m.status === 'locked') && m.date >= today;
  const blocked = (d: string) => d < today || asDate(d).getUTCDay() === 0 || closedSet.has(d);

  function run(action: (p: ActionResult | null, fd: FormData) => Promise<ActionResult>, fields: Record<string, string>) {
    const fd = new FormData();
    Object.entries(fields).forEach(([k, v]) => fd.set(k, v));
    start(async () => {
      const r = await action(null, fd);
      setResult(r);
      if (r.ok) { setSelected(null); setMoving(false); setReason(''); }
    });
  }
  const moveTo = (id: string, date: string) => {
    const m = meals.find((x) => x.id === id);
    if (!m || m.date === date || blocked(date)) return;
    run(staffMoveDelivery, { delivery_id: id, date });
  };

  return (
    <div className="p-4 space-y-4">
      <p className="text-xs text-gray-500">
        {canWrite ? 'Drag a meal to another day, or tap a meal and then tap a day. Tap a meal to skip it or save it as credit.' : 'Plan days at a glance.'}
      </p>

      <div className="grid gap-4 lg:grid-cols-2">
        {months.map((month) => {
          const first = month.getUTCDay() === 0 ? 6 : month.getUTCDay() - 1; // Monday-first grid
          const days = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).getUTCDate();
          return (
            <div key={iso(month)}>
              <p className="font-heading font-black text-sm mb-2">
                {month.toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })}
              </p>
              <div className="grid grid-cols-7 gap-1 text-[11px]">
                {WEEK.map((w) => <div key={w} className="text-center font-bold text-gray-500 pb-1">{w}</div>)}
                {Array.from({ length: first }, (_, i) => <div key={`b${i}`} />)}
                {Array.from({ length: days }, (_, i) => {
                  const d = iso(new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), i + 1)));
                  const isSat = asDate(d).getUTCDay() === 6;
                  const off = blocked(d);
                  const target = !off && (moving || dragOver === d);
                  return (
                    <div
                      key={d}
                      role={moving && !off ? 'button' : undefined}
                      tabIndex={moving && !off ? 0 : undefined}
                      aria-label={moving && !off ? `Move to ${dayLabel(d)}` : undefined}
                      onClick={() => { if (moving && sel && !off) moveTo(sel.id, d); }}
                      onKeyDown={(e) => { if (moving && sel && !off && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); moveTo(sel.id, d); } }}
                      onDragOver={(e) => { if (!off) { e.preventDefault(); setDragOver(d); } }}
                      onDragLeave={() => setDragOver((x) => (x === d ? null : x))}
                      onDrop={(e) => { e.preventDefault(); setDragOver(null); moveTo(e.dataTransfer.getData('text/plain'), d); }}
                      className={cn('min-h-16 rounded-lg border p-1 flex flex-col gap-1',
                        off ? 'bg-gray-50 border-gray-100 text-gray-300' : 'bg-white border-gray-200',
                        isSat && saturdaysOff && !off && 'bg-amber-50/60',
                        d === today && 'ring-2 ring-primary/40',
                        target && 'border-primary border-dashed cursor-pointer',
                        dragOver === d && !off && 'bg-primary/10')}
                    >
                      <span className={cn('font-bold', d === today && 'text-primary')}>
                        {i + 1}{isSat && saturdaysOff && !off ? <span className="font-normal text-amber-700"> off</span> : null}
                      </span>
                      {(byDate.get(d) ?? []).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          draggable={movable(m)}
                          onDragStart={(e) => { e.dataTransfer.setData('text/plain', m.id); e.dataTransfer.effectAllowed = 'move'; }}
                          onClick={(e) => { e.stopPropagation(); setSelected(m.id === selected ? null : m.id); setMoving(false); setResult(null); }}
                          title={`${dayLabel(m.date)} · ${m.slot}${m.extras.length ? ` · ${m.extras.join(', ')}` : ''}`}
                          className={cn('w-full text-left rounded-md px-1 py-0.5 leading-tight border',
                            movable(m) && 'cursor-grab active:cursor-grabbing',
                            m.status === 'scheduled' && 'bg-white border-gray-300 text-gray-800',
                            m.status === 'locked' && 'bg-primary/10 border-primary/40 text-gray-900',
                            m.status === 'delivered' && 'bg-emerald-50 border-emerald-200 text-emerald-800',
                            (m.status === 'skipped' || m.status === 'paused') && 'bg-gray-50 border-gray-200 text-gray-400 line-through',
                            m.credited && 'bg-sky-50 border-sky-200 border-dashed text-sky-800',
                            selected === m.id && 'ring-2 ring-primary')}
                        >
                          <span className="font-bold capitalize">{m.slot === 'lunch' ? 'L' : 'D'}</span>
                          {m.makeUp && <span className="text-[10px]"> · make-up</span>}
                          {m.credited && <span className="text-[10px]"> · credit</span>}
                          {m.extras.length > 0 && <span className="block truncate text-[10px] text-gray-500 no-underline">{m.extras.join(', ')}</span>}
                        </button>
                      ))}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap gap-3 text-[11px] text-gray-500">
        <span><span className="inline-block w-2.5 h-2.5 rounded-sm border border-gray-300 bg-white align-middle" /> booked</span>
        <span><span className="inline-block w-2.5 h-2.5 rounded-sm border border-primary/40 bg-primary/10 align-middle" /> locked (kitchen list)</span>
        <span><span className="inline-block w-2.5 h-2.5 rounded-sm border border-emerald-200 bg-emerald-50 align-middle" /> delivered</span>
        <span><span className="inline-block w-2.5 h-2.5 rounded-sm border border-gray-200 bg-gray-50 align-middle" /> skipped</span>
        <span><span className="inline-block w-2.5 h-2.5 rounded-sm border border-dashed border-sky-200 bg-sky-50 align-middle" /> saved as credit</span>
        <span>L lunch · D dinner</span>
      </div>

      {sel && (
        <div className="rounded-xl border border-gray-200 bg-gray-50 p-3 space-y-3 text-sm">
          <p>
            <span className="font-bold">{dayLabel(sel.date)} · <span className="capitalize">{sel.slot}</span></span>
            <span className="text-gray-500"> · {sel.credited ? 'saved as credit' : sel.status}{sel.makeUp ? ' · make-up' : ''}</span>
            {sel.extras.length > 0 && <span className="block text-xs text-gray-600">With: {sel.extras.join(', ')}</span>}
          </p>
          {canWrite && (
            <div className="flex flex-wrap items-center gap-2">
              {movable(sel) && (
                <>
                  <button type="button" disabled={pending} onClick={() => setMoving((v) => !v)}
                    className={cn('px-3 py-2 rounded-xl text-xs font-bold border', moving ? 'bg-ink text-white border-ink' : 'bg-white border-gray-200')}>
                    {moving ? 'Now tap a day…' : 'Move'}
                  </button>
                  <input type="date" min={today} aria-label="Move to date" disabled={pending}
                    className="rounded-xl border border-gray-200 bg-white px-2 py-1.5 text-xs"
                    onChange={(e) => e.target.value && moveTo(sel.id, e.target.value)} />
                </>
              )}
              {sel.status === 'scheduled' && sel.date >= today && (
                <button type="button" disabled={pending} onClick={() => run(staffSkipDelivery, { delivery_id: sel.id, undo: 'false' })}
                  className="px-3 py-2 rounded-xl text-xs font-bold border bg-white border-gray-200">
                  Skip, add to end of plan
                </button>
              )}
              {sel.status === 'skipped' && (
                <button type="button" disabled={pending} onClick={() => run(staffSkipDelivery, { delivery_id: sel.id, undo: 'true' })}
                  className="px-3 py-2 rounded-xl text-xs font-bold border bg-white border-gray-200">
                  Undo skip
                </button>
              )}
            </div>
          )}
          {canWrite && movable(sel) && (
            <div className="flex flex-wrap items-center gap-2 border-t border-gray-200 pt-3">
              <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Reason (optional)"
                aria-label="Reason for saving as credit" className="flex-1 min-w-40 rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs" />
              <button type="button" disabled={pending} onClick={() => run(staffSaveMealCredit, { delivery_id: sel.id, reason })}
                className="px-3 py-2 rounded-xl text-xs font-bold border bg-white border-sky-300 text-sky-800">
                Save as credit (60 days)
              </button>
              <p className="w-full text-[11px] text-gray-500">Takes the meal off this plan and keeps it on the customer&apos;s account, juice included. Add it to their next plan with Use credits.</p>
            </div>
          )}
        </div>
      )}

      {pending && <p role="status" className="text-xs text-gray-500">Saving…</p>}
      {!pending && result?.message && (
        <p role="status" className={cn('text-xs font-semibold rounded-lg px-3 py-2',
          result.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-700')}>{result.message}</p>
      )}
    </div>
  );
}
