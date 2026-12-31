import { ProductItemType } from '../service/create-quote.service';
import { ADDON_ITEM_IDS, ADDON_SLOT, AddonSlot, QUOTE_BRACKET_ID_OFFSET, QUOTE_NON_EXTRAS_PATTERN } from './quote.constants';
import { NON_STANDARD_RAL_LABEL } from './addon-defaults';

/**
 * Links the lines of a saved quote back to the add-on controls on the form, so that unticking
 * an add-on removes its line and picking another one replaces it.
 * Shared by Create / Final Quote, Invoice and the Quick Calculator.
 */

export interface AddonLine {
  id?: number;
  productItemId?: number | null;
  description: string;
  unitPrice: number;
}

/** Ids for bracket lines that came from a saved quote: they keep their saved price. */
const SAVED_BRACKET_ID_OFFSET = QUOTE_BRACKET_ID_OFFSET + 100000;

const SLOT_BY_PRODUCT_TYPE: Record<number, AddonSlot> = {
  [ProductItemType.Brackets]:           ADDON_SLOT.BRACKET,
  [ProductItemType.Motors]:             ADDON_SLOT.MOTOR,
  [ProductItemType.Valance]:            ADDON_SLOT.VALANCE,
  [ProductItemType.NonStandardRals]:    ADDON_SLOT.RAL,
  [ProductItemType.ShadePlus]:          ADDON_SLOT.SHADEPLUS,
  [ProductItemType.LightingCassettes]:  ADDON_SLOT.LIGHTING,
  [ProductItemType.WallSealingProfile]: ADDON_SLOT.WALLSEALING,
  [ProductItemType.Controls]:           ADDON_SLOT.CONTROL,
  [ProductItemType.Heaters]:            ADDON_SLOT.HEATER,
  [ProductItemType.FrameColour]:        ADDON_SLOT.FRAMECOLOUR,
};

/** Add-ons saved without a product type are recognised by the text the form writes. */
const SLOT_BY_DESCRIPTION: [RegExp, AddonSlot][] = [
  [/^corrosion protection$/i,              ADDON_SLOT.CORROSIONPROTECTION],
  [/^travel surcharge\s*-\s*over 50km/i,   ADDON_SLOT.OVER50KM],
  [/^electric connection\b|qualified electrician/i, ADDON_SLOT.ELECTRICIAN],
  [/^wind sensor\b/i,                      ADDON_SLOT.WINDSENSOR],
  [/^fabric code:/i,                       ADDON_SLOT.FABRICCODE],
  [/^installation fee$/i,                  ADDON_SLOT.INSTALLATION],
];

function slotOf(line: AddonLine): AddonSlot | null {
  if (line.id !== undefined) {
    if (line.id >= QUOTE_BRACKET_ID_OFFSET) return ADDON_SLOT.BRACKET;
    const slot = (Object.keys(ADDON_ITEM_IDS) as AddonSlot[]).find(s => ADDON_ITEM_IDS[s] === line.id);
    if (slot) return slot;
  }
  const byType = SLOT_BY_PRODUCT_TYPE[Number(line.productItemId)];
  if (byType) return byType;
  const text = (line.description ?? '').trim();
  const byText = SLOT_BY_DESCRIPTION.find(([pattern]) => pattern.test(text));
  if (byText) return byText[1];
  // Any other typed-in line goes in the "Extras" box.
  const isExtra = !!text && !line.productItemId && !/\bwide x\b/i.test(text) && !QUOTE_NON_EXTRAS_PATTERN.test(text);
  return isExtra ? ADDON_SLOT.ARM : null;
}

/** Gives saved lines the ids the add-on controls use. Only the first line of each add-on gets one. */
export function tagAddonLines<T extends AddonLine>(lines: T[]): T[] {
  const used = new Set<number>();
  let bracketCount = 0;
  return lines.map(line => {
    const slot = slotOf(line);
    if (!slot) return line;
    const id = slot === ADDON_SLOT.BRACKET ? SAVED_BRACKET_ID_OFFSET + bracketCount++ : ADDON_ITEM_IDS[slot];
    if (used.has(id)) return line;
    used.add(id);
    return { ...line, id };
  });
}

const normalise = (text: string) => (text ?? '').replace(/^surcharge for\s*/i, '').trim().toLowerCase();
const matches = (left: string, right: string) => normalise(left) === normalise(right);

/** Saved bracket line whose bracket is still selected: kept as it is, at its saved price. */
export function isKeptBracketLine(line: AddonLine, selectedBrackets: string[]): boolean {
  return line.id !== undefined && line.id >= SAVED_BRACKET_ID_OFFSET &&
    selectedBrackets.some(name => matches(name, line.description));
}

/** Selected brackets that still need a line, i.e. have no kept saved line. */
export function bracketsWithoutKeptLine(lines: AddonLine[], selectedBrackets: string[]): string[] {
  const kept = lines.filter(l => isKeptBracketLine(l, selectedBrackets));
  return selectedBrackets.filter(name => !kept.some(l => matches(name, l.description)));
}

export interface AddonOptions {
  brackets: { bracketName: string }[];
  motors: { motorId: number; description: string }[];
  heaters: { heaterId: number; description: string }[];
  controls: { controlId: number; description: string }[];
  lighting: { lightingId: number; description: string }[];
  shadePlus: { shadePlusId: number; description: string }[];
  frameColours: { frameColourOptionId: number; description: string; isNonStandardRAL: unknown }[];
}

/** Add-on control values matching the lines. The names are the form fields, for Object.assign. */
export function addonSelectionsFromLines(lines: AddonLine[], options: AddonOptions) {
  const find = (slot: AddonSlot) => lines.find(l => slotOf(l) === slot);
  const pick = <O extends { description: string }>(slot: AddonSlot, list: O[]): O | undefined => {
    const line = find(slot);
    return line && list.find(o => matches(o.description, line.description));
  };

  const shadeOption = pick(ADDON_SLOT.SHADEPLUS, options.shadePlus);
  const corrosion = find(ADDON_SLOT.CORROSIONPROTECTION);
  const extra = find(ADDON_SLOT.ARM);

  let selectedRalType: '' | 'standard' | 'nonstandard' = find(ADDON_SLOT.RAL) ? 'nonstandard' : '';
  let selectedFrameColourId: number | null = null;
  let ralCustomCode = '';
  const frame = find(ADDON_SLOT.FRAMECOLOUR);
  if (frame) {
    const colour = frame.description.replace(/^frame colour\s*-\s*/i, '').replace(/\s*\([^)]*\)\s*$/, '');
    const option = options.frameColours.find(o => matches(o.description, colour));
    if (option) {
      const nonStandard = option.isNonStandardRAL;
      selectedFrameColourId = option.frameColourOptionId;
      selectedRalType = nonStandard === true || nonStandard === 1 || nonStandard === '1' ? 'nonstandard' : 'standard';
    } else if (matches(colour, NON_STANDARD_RAL_LABEL)) {
      selectedRalType = 'nonstandard';
    }
    ralCustomCode = frame.description.match(/\(([^)]*)\)\s*$/)?.[1] ?? '';
  }

  return {
    selectedBrackets: lines.filter(l => slotOf(l) === ADDON_SLOT.BRACKET).map(l =>
      options.brackets.find(o => matches(o.bracketName, l.description))?.bracketName ?? l.description),
    selectedMotor: pick(ADDON_SLOT.MOTOR, options.motors)?.motorId.toString() ?? '',
    selectedHeater: pick(ADDON_SLOT.HEATER, options.heaters)?.heaterId.toString() ?? '',
    selectedControl: pick(ADDON_SLOT.CONTROL, options.controls)?.controlId.toString() ?? '',
    selectedLightingCassette: pick(ADDON_SLOT.LIGHTING, options.lighting)?.lightingId.toString() ?? '',
    includeShadeplus: !!find(ADDON_SLOT.SHADEPLUS),
    selectedShadePlusId: shadeOption?.shadePlusId ?? null,
    selectedShadePlusDescription: shadeOption?.description ?? '',
    includeValanceStyle: !!find(ADDON_SLOT.VALANCE),
    selectedValanceType: find(ADDON_SLOT.VALANCE)?.description.match(/valance style\s+(.+)$/i)?.[1] ?? '',
    includeWallSealing: !!find(ADDON_SLOT.WALLSEALING),
    selectedRalType,
    selectedFrameColourId,
    ralCustomCode,
    includeCorrosionProtection: !!corrosion,
    corrosionProtectionPrice: corrosion?.unitPrice ?? 0,
    over50Km: !!find(ADDON_SLOT.OVER50KM),
    includeElectrician: !!find(ADDON_SLOT.ELECTRICIAN),
    extrasDescription: extra?.description ?? '',
    extrasPrice: extra?.unitPrice ?? 0,
    fabricCode: find(ADDON_SLOT.FABRICCODE)?.description.replace(/^fabric code:\s*/i, '') ?? '',
  };
}
