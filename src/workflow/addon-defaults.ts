/**
 * Default bracket / motor for the quote screens (Create / Final Quote, Invoice, Quick Calculator).
 *
 * Brackets and motors are stored per arm type, and the arm type follows from the chosen
 * width and projection. So a product can have one Default (ticked in Configuration) per
 * arm type: the one matching the current arm type wins, then one for all arm types.
 */

interface DefaultableOption { isDefault?: boolean; armTypeId?: number | null; }

/** The Default option for this arm type: exact arm type first, then "all arm types", then any default. */
export function pickDefaultOption<T extends DefaultableOption>(options: T[], armTypeId: number | null): T | undefined {
  const defaults = options.filter(o => o.isDefault);
  return defaults.find(o => armTypeId != null && o.armTypeId === armTypeId)
      ?? defaults.find(o => o.armTypeId == null)
      ?? defaults[0];
}

/** Default motor; falls back to the old rule (radio-controlled, 1 channel) until one is ticked. */
export function pickDefaultMotor<T extends DefaultableOption & { description: string }>(
  motors: T[], armTypeId: number | null
): T | undefined {
  return pickDefaultOption(motors, armTypeId) ?? motors.find(m => {
    const d = m.description.toLowerCase();
    return d.includes('radio-contr') && d.includes('1 ch') && !d.includes('manual override');
  });
}

/**
 * Bracket selection after the bracket list is reloaded for a new width / projection.
 * The user's own choice is kept while still available; a selection the screen made
 * itself (the previous default) or one no longer offered is replaced by the new default.
 */
export function nextBracketSelection<T extends DefaultableOption & { bracketName: string }>(
  brackets: T[], armTypeId: number | null, selected: string[], lastAuto: string[]
): { selected: string[]; auto: string[] } {
  const available = selected.filter(n => brackets.some(b => b.bracketName === n));
  const wasAuto = selected.length > 0 && sameNames(selected, lastAuto);
  if (available.length > 0 && !wasAuto) return { selected: available, auto: lastAuto };
  const def = pickDefaultOption(brackets, armTypeId);
  const next = def ? [def.bracketName] : [];
  return { selected: next, auto: next };
}

/** Motor selection after the motor list is reloaded: same rule as brackets. */
export function nextMotorSelection<T extends DefaultableOption & { motorId: number; description: string }>(
  motors: T[], armTypeId: number | null, selected: string, lastAuto: string
): { selected: string; auto: string } {
  const available = !!selected && motors.some(m => m.motorId.toString() === selected);
  const wasAuto = !!selected && selected === lastAuto;
  if (available && !wasAuto) return { selected, auto: lastAuto };
  const def = pickDefaultMotor(motors, armTypeId);
  const next = def ? def.motorId.toString() : '';
  return { selected: next, auto: next };
}

/** Price to charge: €0 when the option is ticked "Included in price". */
export function chargedPrice(option: { price: number; isPriceIgnored?: boolean }): number {
  return option.isPriceIgnored ? 0 : option.price;
}

function sameNames(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every(n => b.includes(n));
}

/** Shown on the quote when a non-standard RAL is charged without picking a listed frame colour. */
export const NON_STANDARD_RAL_LABEL = 'Non-Standard RAL';

/** Line text for a frame colour: the listed colour, or any RAL colour typed by the user. */
export function frameColourLine(colour: string | undefined, ralCode: string): string {
  const code = ralCode.trim();
  return `Frame Colour - ${colour ?? NON_STANDARD_RAL_LABEL}` + (code ? ` (${code})` : '');
}
