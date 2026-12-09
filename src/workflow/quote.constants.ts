export const QUOTE_VAT_RATE          = 13.5;
export const QUOTE_SUPPLY_ONLY_VAT_RATE = 23;
export const QUOTE_ELECTRICIAN_PRICE = 280.00;
export const QUOTE_BRACKET_ID_OFFSET = 200000;
export const QUOTE_OVER_50KM_PRICE   = 350.00;
/** Default "Delivery Fee" line every quote carries (Create Quote + Instant Quote). */
export const QUOTE_DELIVERY_FEE      = 950.00;
export const QUOTE_DELIVERY_FEE_DESCRIPTION = 'Delivery Fee';
/** Matches an existing delivery line ("Delivery Fee", "Delivery & Installation Fee"). */
export const QUOTE_DELIVERY_FEE_PATTERN = /^delivery(?:\s+(?:and|&)\s+installation)?\s+fee$/i;

/**
 * Untagged lines that have their own control on the form, so must never be
 * restored into the free-text "Extras" box when a quote is reopened.
 */
export const QUOTE_NON_EXTRAS_PATTERN =
  /^(corrosion protection|travel surcharge|electric connection|wind sensor|delivery(?:\s+(?:and|&)\s+installation)?\s+fee$|installation fee$|fabric code:)/i;

/** Formats centimetres as metres for line descriptions, keeping decimals (150 → "1.5m"). */
export function formatCmAsMetres(cm: number): string {
  return (cm / 100).toFixed(2).replace(/\.?0+$/, '') + 'm';
}

/** Width / projection (cm) parsed back from an awning line description. */
export function parseAwningDimensions(description: string): { widthCm: number; projectionCm: number } | null {
  const m = description.match(/(\d+(?:\.\d+)?)m\s+wide\s+x\s+(\d+(?:\.\d+)?)m\s+projection/i);
  return m ? { widthCm: Math.round(parseFloat(m[1]) * 100), projectionCm: Math.round(parseFloat(m[2]) * 100) } : null;
}
export const CORROSION_PROTECTION_MULTIPLIER = 2.5;

export const ADDON_SLOT = {
  BRACKET:             'bracket',
  ARM:                 'arm',
  MOTOR:               'motor',
  HEATER:              'heater',
  ELECTRICIAN:         'electrician',
  INSTALLATION:        'installation',
  RAL:                 'ral',
  SHADEPLUS:           'shadeplus',
  VALANCE:             'valance',
  WALLSEALING:         'wallsealing',
  LIGHTING:            'lighting',
  CONTROL:             'control',
  FRAMECOLOUR:         'framecolour',
  WINDSENSOR:          'windsensor',
  CORROSIONPROTECTION: 'corrosionprotection',
  OVER50KM:            'over50km',
  FABRICCODE:          'fabriccode',
} as const;

export type AddonSlot = typeof ADDON_SLOT[keyof typeof ADDON_SLOT];

export const ADDON_ITEM_IDS: Record<AddonSlot, number> = {
  bracket:             100001,
  arm:                 100002,
  motor:               100003,
  heater:              100004,
  electrician:         100005,
  installation:        100006,
  ral:                 100007,
  shadeplus:           100008,
  valance:             100009,
  wallsealing:         100010,
  lighting:            100011,
  control:             100012,
  framecolour:         100013,
  windsensor:          100014,
  corrosionprotection: 100015,
  over50km:            100016,
  fabriccode:          100017,
};

export const ADDON_SLOT_ORDER: AddonSlot[] = [
  ADDON_SLOT.BRACKET, ADDON_SLOT.ARM,          ADDON_SLOT.MOTOR,      ADDON_SLOT.HEATER,
  ADDON_SLOT.ELECTRICIAN, ADDON_SLOT.INSTALLATION, ADDON_SLOT.RAL,   ADDON_SLOT.SHADEPLUS,
  ADDON_SLOT.VALANCE, ADDON_SLOT.WALLSEALING,  ADDON_SLOT.LIGHTING,   ADDON_SLOT.CONTROL,
  ADDON_SLOT.FRAMECOLOUR, ADDON_SLOT.WINDSENSOR, ADDON_SLOT.CORROSIONPROTECTION, ADDON_SLOT.OVER50KM,
  ADDON_SLOT.FABRICCODE,
];
