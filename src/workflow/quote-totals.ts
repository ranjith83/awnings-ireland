import { QUOTE_DELIVERY_FEE_PATTERN } from './quote.constants';

/** Minimal line shape shared by quote, invoice and calculator items. */
export interface TotalsLine {
  description?: string;
  quantity: number;
  unitPrice: number;
  taxRate?: number;
  discountPercentage?: number;
}

export interface QuoteTotals {
  /** Sum of the line items only (the delivery fee is shown on its own row). */
  subtotal: number;
  deliveryFee: number;
  itemDiscount: number;
  quoteDiscount: number;
  totalDiscount: number;
  totalTax: number;
  total: number;
}

export interface QuoteTotalsOptions {
  /** Delivery fee added under the totals (not a line item). 0 = none. */
  deliveryFee: number;
  /** VAT rate applied to the delivery fee (the quote's VAT rate). */
  deliveryTaxRate: number;
  discountType?: string | null;
  discountValue?: number | null;
}

/** True for a saved "Delivery Fee" (or older "Delivery & Installation Fee") line. */
export function isDeliveryFeeLine(description: string | null | undefined): boolean {
  return QUOTE_DELIVERY_FEE_PATTERN.test((description ?? '').trim());
}

/** The item list without delivery lines: the fee is shown under the totals instead. */
export function withoutDeliveryFeeLines<T extends { description: string }>(items: T[]): T[] {
  return items.filter(item => !isDeliveryFeeLine(item.description));
}

/**
 * Quote / invoice totals with the delivery fee shown on its own row.
 * The API saves the fee as a "Delivery Fee" line, so the figures must match that line:
 * it counts towards a percentage discount and is taxed at the quote's VAT rate.
 */
export function calculateQuoteTotals(items: TotalsLine[], options: QuoteTotalsOptions): QuoteTotals {
  const deliveryFee = options.deliveryFee || 0;
  const subtotal = items.reduce((sum, i) => sum + i.quantity * i.unitPrice, 0);
  const itemDiscount = items.reduce(
    (sum, i) => sum + i.quantity * i.unitPrice * ((i.discountPercentage || 0) / 100), 0);

  const discountBase = subtotal + deliveryFee;
  let quoteDiscount = 0;
  // No lines, nothing to discount: otherwise a fixed discount shows a negative total.
  if (discountBase > 0 && options.discountType && (options.discountValue || 0) > 0) {
    if (options.discountType === 'Percentage') quoteDiscount = discountBase * (options.discountValue! / 100);
    else if (options.discountType === 'Fixed') quoteDiscount = options.discountValue!;
  }

  const lineTax = items.reduce((sum, i) => {
    const line = i.quantity * i.unitPrice;
    const disc = line * ((i.discountPercentage || 0) / 100);
    return sum + (line - disc) * ((i.taxRate || 0) / 100);
  }, 0);
  const deliveryTax = deliveryFee * ((options.deliveryTaxRate || 0) / 100);

  const afterItemDiscount = discountBase - itemDiscount;
  let totalTax = lineTax + deliveryTax;
  if (quoteDiscount > 0 && afterItemDiscount > 0) {
    totalTax = totalTax * (1 - quoteDiscount / afterItemDiscount);
  }

  return {
    subtotal,
    deliveryFee,
    itemDiscount,
    quoteDiscount,
    totalDiscount: itemDiscount + quoteDiscount,
    totalTax,
    total: discountBase - itemDiscount - quoteDiscount + totalTax
  };
}

/**
 * Totals for a saved quote / invoice as the API returns it: the "Delivery Fee" line is
 * taken out of the items and shown as the delivery fee, taxed at that line's own rate.
 */
export function calculateSavedTotals(
  items: (TotalsLine & { description: string })[],
  options: { discountType?: string | null; discountValue?: number | null; fallbackTaxRate: number }
): QuoteTotals {
  const deliveryLines = items.filter(i => isDeliveryFeeLine(i.description));
  return calculateQuoteTotals(withoutDeliveryFeeLines(items), {
    deliveryFee:     deliveryLines.reduce((sum, i) => sum + i.quantity * i.unitPrice, 0),
    deliveryTaxRate: deliveryLines[0]?.taxRate ?? options.fallbackTaxRate,
    discountType:    options.discountType,
    discountValue:   options.discountValue
  });
}
