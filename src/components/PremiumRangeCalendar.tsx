import React from 'react';
import {
  addMonths,
  eachDayOfInterval,
  endOfDay,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  isWithinInterval,
  startOfDay,
  startOfMonth,
  startOfWeek,
} from 'date-fns';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export type PremiumRangeCalendarProps = {
  month: Date;
  range: { start: Date | null; end: Date | null };
  onMonthChange: (date: Date) => void;
  onSelectDate: (date: Date) => void;
  onClear: () => void;
  onApply: () => void;
  className?: string;
  compact?: boolean;
};

export const PremiumRangeCalendar = ({
  month,
  range,
  onMonthChange,
  onSelectDate,
  onClear,
  onApply,
  className,
  compact = false,
}: PremiumRangeCalendarProps) => {
  const monthStart = startOfMonth(month);
  const monthEnd = endOfMonth(month);
  const calendarStart = startOfWeek(monthStart, { weekStartsOn: 1 });
  const calendarEnd = endOfWeek(monthEnd, { weekStartsOn: 1 });
  const days = eachDayOfInterval({ start: calendarStart, end: calendarEnd });

  const isInRange = (date: Date) =>
    range.start && range.end
      ? isWithinInterval(date, { start: startOfDay(range.start), end: endOfDay(range.end) })
      : false;

  return (
    <div
      className={
        className ||
        'absolute right-0 top-[calc(100%+0.5rem)] z-30 w-[22rem] overflow-hidden rounded-[1.75rem] border border-zinc-200/80 bg-white/95 shadow-2xl shadow-zinc-200 backdrop-blur'
      }
    >
      {compact && (
        <div className="bg-zinc-50 border-b border-zinc-150 px-4 py-2 flex items-center justify-between">
          <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider">Date Range</span>
          <span className="text-xs font-bold text-zinc-800">
            {range.start ? format(range.start, 'dd MMM yyyy') : 'Start'}{' '}
            <span className="text-zinc-400 font-normal">to</span>{' '}
            {range.end ? format(range.end, 'dd MMM yyyy') : 'End'}
          </span>
        </div>
      )}

      <div className={`bg-gradient-to-br from-orange-50 via-white to-emerald-50 ${compact ? 'p-3' : 'p-4'}`}>
        {!compact ? (
          <div className="mb-4 flex items-center justify-between">
            <div>
              <p className="text-[10px] font-mono uppercase tracking-[0.2em] text-zinc-400">Date Range</p>
              <p className="mt-1 text-sm font-bold text-zinc-900">
                {range.start ? format(range.start, 'dd MMM yyyy') : 'Start date'}{' '}
                <span className="text-zinc-400">to</span>{' '}
                {range.end ? format(range.end, 'dd MMM yyyy') : 'End date'}
              </p>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => onMonthChange(addMonths(month, -1))}
                className="rounded-full border border-zinc-200 bg-white p-2 text-zinc-500 hover:text-zinc-900"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => onMonthChange(addMonths(month, 1))}
                className="rounded-full border border-zinc-200 bg-white p-2 text-zinc-500 hover:text-zinc-900"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        ) : (
          <div className="mb-2 flex items-center justify-between">
            <p className="text-xs font-bold text-zinc-800">{format(month, 'MMMM yyyy')}</p>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => onMonthChange(addMonths(month, -1))}
                className="rounded-full border border-zinc-200 bg-white p-1 text-zinc-500 hover:text-zinc-950 transition-colors"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onMonthChange(addMonths(month, 1))}
                className="rounded-full border border-zinc-200 bg-white p-1 text-zinc-500 hover:text-zinc-950 transition-colors"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {!compact && (
          <div className="mb-3 flex items-center justify-between">
            <p className="text-sm font-semibold text-zinc-800">{format(month, 'MMMM yyyy')}</p>
            <p className="text-xs text-zinc-500">Pick a start and end date</p>
          </div>
        )}

        <div
          className={`grid grid-cols-7 gap-1 text-center font-mono uppercase tracking-wider text-zinc-400 ${
            compact ? 'text-[9px]' : 'text-[10px]'
          }`}
        >
          {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => (
            <span key={day} className="py-0.5">
              {day}
            </span>
          ))}
        </div>

        <div className="mt-1 grid grid-cols-7 gap-1">
          {days.map((day) => {
            const selected =
              (range.start && isSameDay(day, range.start)) || (range.end && isSameDay(day, range.end));
            const inRange = isInRange(day);
            return (
              <button
                key={day.toISOString()}
                type="button"
                onClick={() => onSelectDate(day)}
                className={`relative rounded-xl font-medium transition-all ${compact ? 'h-8 text-xs' : 'h-11 text-sm'} ${
                  selected
                    ? 'bg-orange-500 text-white shadow-lg shadow-orange-200'
                    : inRange
                      ? 'bg-orange-100 text-orange-700'
                      : isSameMonth(day, month)
                        ? 'text-zinc-700 hover:bg-white hover:shadow-sm'
                        : 'text-zinc-300'
                }`}
              >
                {format(day, 'd')}
              </button>
            );
          })}
        </div>
      </div>

      <div
        className={`flex items-center justify-between border-t border-zinc-100 ${
          compact ? 'px-3.5 py-2' : 'px-4 py-3'
        }`}
      >
        <button
          type="button"
          onClick={onClear}
          className={`${compact ? 'text-[11px]' : 'text-xs'} font-semibold text-zinc-500 hover:text-zinc-900`}
        >
          Clear
        </button>
        <button
          type="button"
          onClick={onApply}
          className={`bg-orange-500 font-semibold text-white hover:bg-orange-600 transition-colors ${
            compact ? 'rounded-lg px-2.5 py-1.5 text-[11px]' : 'rounded-xl px-3 py-2 text-xs'
          }`}
        >
          Apply Range
        </button>
      </div>
    </div>
  );
};
