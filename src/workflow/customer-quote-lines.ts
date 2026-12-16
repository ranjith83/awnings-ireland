import { ProductItemType } from '../service/create-quote.service';
import { ADDON_ITEM_IDS, ADDON_SLOT } from './quote.constants';
import { withoutDeliveryFeeLines } from './quote-totals';

/**
 * "All-in" layout for the quote / invoice sent to the customer: the awning and everything
 * ticked or filled in with it (brackets, motor, controls, lighting, ShadePlus, wind sensor,
 * corrosion protection, extras, ...) become ONE line that lists every part with a single
 * price. Only the heater and the electrician fee (third party) keep their own priced line.
 * Prices are only regrouped, so the subtotal, VAT and total are unchanged.
 */

export interface AllInSourceLine {
  description: string;
  quantity: number;
  unitPrice: number;
  tax: number;
  /** Line amount excluding VAT, after any line discount. */
  amount: number;
  /** ProductItemType saved with the line (brackets, motors, heaters, ...). */
  productItemId?: number | null;
  /** Client-side add-on slot id (ADDON_ITEM_IDS / bracket offset) on the quote / invoice forms. */
  addonId?: number | null;
}

export interface AllInLine {
  description: string;
  quantity: number;
  unitPrice: number;
  tax: number;
  amount: number;
}

/** The main awning line, e.g. "Markilux 990 closed cassette awning 4m wide x 3m projection Supply & Fit". */
export function isAwningLine(description: string | null | undefined): boolean {
  return /\bwide\s+x\b/i.test(description ?? '');
}

/** Third-party items that keep their own price on the customer's quote / invoice. */
const SEPARATE_PRODUCT_TYPES = new Set<number>([ProductItemType.Heaters]);
const SEPARATE_ADDON_IDS = new Set<number>([ADDON_ITEM_IDS[ADDON_SLOT.HEATER], ADDON_ITEM_IDS[ADDON_SLOT.ELECTRICIAN]]);
/** Saved electrician line ("Electric connection by our Qualified Electrician"). */
const ELECTRICIAN_DESCRIPTION_PATTERN = /^electric connection\b/i;

/**
 * True when the line belongs inside the awning's all-in price: everything that was ticked
 * or filled in (brackets, motor, controls, lighting, ShadePlus, wind sensor, extras, ...),
 * except the heater and the electrician fee, which are third party.
 */
export function isIncludedInAllInPrice(line: AllInSourceLine): boolean {
  if (SEPARATE_PRODUCT_TYPES.has(Number(line.productItemId))) return false;
  if (SEPARATE_ADDON_IDS.has(Number(line.addonId))) return false;
  return !ELECTRICIAN_DESCRIPTION_PATTERN.test((line.description ?? '').trim());
}

/**
 * "Markilux 990 closed cassette awning 4m wide x 3m projection Supply & Fit" →
 * "Supply and Fit" / "Markilux 990 closed cassette awning" / "4m wide x 3m projection".
 * The size text is kept exactly as written.
 */
function formatAwningDescription(description: string): string[] {
  const m = description.trim().match(/^(.*?)\s*(\S+\s+wide\s+x\s+\S+\s+projection)\s*(supply\s*(?:&|and)\s*fit|supply\s+only)?\s*$/i);
  if (!m) return [description.trim()];
  const supply = !m[3] ? null : /only/i.test(m[3]) ? 'Supply Only' : 'Supply and Fit';
  return [supply, m[1], m[2]].filter((s): s is string => !!s && !!s.trim());
}

/** Part name for the all-in list: no prices, no "Surcharge for" prefix. */
function formatIncludedDescription(description: string): string {
  const text = (description ?? '').trim()
    .replace(/^surcharge for\s*/i, '')
    .replace(/\s*[-–(]?\s*€\s*\d[\d,]*(?:\.\d+)?\)?/g, '')   // "Wind Sensor - Yes - €250" → "Wind Sensor - Yes"
    .replace(/\s*-\s*yes$/i, '')                              // → "Wind Sensor"
    .replace(/^fabric code:\s*/i, 'Fabric: ')
    .trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Regroups the lines into the all-in layout. Lines without an awning line
 * (e.g. a site visit fee) are returned unchanged.
 */
export function toAllInLines(lines: AllInSourceLine[]): AllInLine[] {
  const plain = (l: AllInSourceLine): AllInLine =>
    ({ description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, tax: l.tax, amount: l.amount });

  if (!lines.some(l => isAwningLine(l.description))) return lines.map(plain);

  type Group = { main: AllInSourceLine; parts: string[]; amount: number };
  const groups: Group[] = [];
  const out: (Group | AllInLine)[] = [];
  const orphans: AllInSourceLine[] = []; // parts listed before any awning line

  const addPart = (group: Group, line: AllInSourceLine) => {
    group.amount += line.amount;
    const text = formatIncludedDescription(line.description);
    if (text && !group.parts.some(p => p.toLowerCase() === text.toLowerCase())) group.parts.push(text);
  };

  for (const line of lines) {
    if (isAwningLine(line.description)) {
      const group: Group = { main: line, parts: [], amount: line.amount };
      groups.push(group);
      out.push(group);
    } else if (isIncludedInAllInPrice(line)) {
      const group = groups[groups.length - 1];
      if (group) addPart(group, line); else orphans.push(line);
    } else if ((line.description ?? '').trim() || line.amount !== 0) {
      out.push(plain(line));
    }
  }
  orphans.forEach(line => addPart(groups[0], line));

  return out.map(entry => {
    if (!('main' in entry)) return entry;
    const quantity = entry.main.quantity || 1;
    const amount = round2(entry.amount);
    return {
      description: [...formatAwningDescription(entry.main.description), ...entry.parts].join('\n'),
      quantity,
      unitPrice: round2(amount / quantity),
      tax: entry.main.tax,
      amount
    };
  });
}

/** All-in lines of a saved quote as the API returns it (the delivery fee stays on its own row). */
export function allInLinesOfQuote(
  quote: { quoteItems?: { description: string; quantity: number; unitPrice: number; taxRate?: number | null;
                          discountPercentage?: number | null; productItemId?: number | null }[] | null }
): AllInLine[] {
  return toAllInLines(withoutDeliveryFeeLines(quote.quoteItems ?? []).map(i => ({
    description:   i.description,
    quantity:      i.quantity,
    unitPrice:     i.unitPrice,
    tax:           i.taxRate ?? 0,
    amount:        i.quantity * i.unitPrice * (1 - (i.discountPercentage || 0) / 100),
    productItemId: i.productItemId
  })));
}
