import { QuoteDto } from '../service/create-quote.service';

export interface QuoteModelSummary {
  /** e.g. "Markilux 6000" */
  model: string;
  /** e.g. "4m x 3m", or '' when the quote has no main awning line */
  size: string;
}

/**
 * Model and size of a saved quote, read from its main awning line, which the
 * quote form writes as
 * "<Model> closed cassette awning <W>m wide x <P>m projection <Supply & Fit|Supply Only>".
 * Falls back to the workflow's product name when there is no such line.
 */
export function quoteModelSummary(q: QuoteDto, fallbackModel = ''): QuoteModelSummary {
  const base = (q.quoteItems || []).find(i => /\bwide x\b/i.test(i.description || ''));
  if (!base) return { model: fallbackModel, size: '' };

  const desc = base.description;
  const sizeMatch = desc.match(/(\d+(?:\.\d+)?m) wide x (\d+(?:\.\d+)?m) projection/i);
  const modelMatch = desc.match(/^(.*?)\s+closed cassette awning/i);
  return {
    model: modelMatch?.[1]?.trim() || fallbackModel,
    size:  sizeMatch ? `${sizeMatch[1]} x ${sizeMatch[2]}` : ''
  };
}

/**
 * The API stores timestamps such as Quote.CreatedAt in UTC but sends them
 * without a "Z", which the browser would read as local time (an hour early
 * during Irish summer time). Marks such values as UTC.
 */
export function utcDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  if (value instanceof Date) return value;
  const hasZone = /(Z|[+-]\d{2}:?\d{2})$/i.test(value);
  return new Date(hasZone || !value.includes('T') ? value : `${value}Z`);
}
