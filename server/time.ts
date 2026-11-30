export const SHANGHAI_TZ = 'Asia/Shanghai';

const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

export function nowIso(now = new Date()): string {
  return now.toISOString();
}

function pad(value: string): string {
  return value.length === 1 ? `0${value}` : value;
}

export function shanghaiParts(date: Date): {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  second: string;
} {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: SHANGHAI_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const bag: Record<string, string> = {};
  for (const part of fmt.formatToParts(date)) {
    if (part.type !== 'literal') bag[part.type] = part.value;
  }
  let hour = bag.hour ?? '00';
  if (hour === '24') hour = '00';
  return {
    year: bag.year ?? '0000',
    month: pad(bag.month ?? '00'),
    day: pad(bag.day ?? '00'),
    hour: pad(hour),
    minute: pad(bag.minute ?? '00'),
    second: pad(bag.second ?? '00'),
  };
}

/** 把北京时间墙钟显示成 YYYY-MM-DD HH:mm:ss。 */
export function formatShanghai(input: string | Date | null | undefined): string | null {
  if (!input) return null;
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return null;
  const p = shanghaiParts(date);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

/**
 * 把没有时区的 YYYY-MM-DDTHH:mm 当作北京时间。
 * 非法日历日期（例如 2 月 31 日）返回 null。
 */
export function shanghaiLocalToUtcIso(local: string): string | null {
  const match = LOCAL_RE.exec(local.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const utc = new Date(Date.UTC(year, month - 1, day, hour - 8, minute, 0, 0));
  const back = shanghaiParts(utc);
  if (
    Number(back.year) !== year ||
    Number(back.month) !== month ||
    Number(back.day) !== day ||
    Number(back.hour) !== hour ||
    Number(back.minute) !== minute
  ) {
    return null;
  }
  return utc.toISOString();
}

export function formatShanghaiInput(date: Date): string {
  const parts = shanghaiParts(date);
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export function addMilliseconds(iso: string, ms: number): string {
  return new Date(Date.parse(iso) + ms).toISOString();
}
