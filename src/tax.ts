export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export type TaxLine = { amount: number; hsn: string; taxRate: number; kind: 'part' | 'labour' };

/**
 * GST is worked out per HSN/SAC + rate group, like the printed summary table.
 * The discount is shared between the lines in proportion to their amount.
 */
export function gstTotals(lines: TaxLine[], discount: number, interState: boolean) {
  const subtotal = round2(lines.reduce((sum, l) => sum + l.amount, 0));
  let left = discount;
  const groups = new Map<string, { kind: TaxLine['kind']; hsn: string; rate: number; taxable: number }>();
  lines.forEach((l, i) => {
    // The last line takes the remainder, so the shares always add up to the discount.
    const share =
      i === lines.length - 1 ? left : subtotal ? round2((discount * l.amount) / subtotal) : 0;
    left = round2(left - share);
    const key = `${l.kind}|${l.hsn}|${l.taxRate}`;
    const group = groups.get(key) ?? { kind: l.kind, hsn: l.hsn, rate: l.taxRate, taxable: 0 };
    group.taxable = round2(group.taxable + l.amount - share);
    groups.set(key, group);
  });

  const taxSummary = [...groups.values()].map((g) => {
    const half = interState ? 0 : round2((g.taxable * g.rate) / 200);
    return { ...g, cgst: half, sgst: half, igst: interState ? round2((g.taxable * g.rate) / 100) : 0 };
  });
  const sum = (key: 'cgst' | 'sgst' | 'igst') => round2(taxSummary.reduce((s, g) => s + g[key], 0));
  const cgst = sum('cgst');
  const sgst = sum('sgst');
  const igst = sum('igst');
  const taxAmount = round2(cgst + sgst + igst);
  return {
    subtotal,
    taxSummary,
    cgst,
    sgst,
    igst,
    taxAmount,
    total: round2(subtotal - discount + taxAmount),
  };
}

/** Indian financial year (April to March), e.g. "2026-12-18" -> "26-27". */
export function financialYear(isoDate: string): string {
  const [year, month] = isoDate.split('-').map(Number) as [number, number];
  const start = month >= 4 ? year : year - 1;
  return `${String(start % 100).padStart(2, '0')}-${String((start + 1) % 100).padStart(2, '0')}`;
}

export const billNumber = (type: 'simple' | 'gst', year: string, seq: number) =>
  `${type === 'gst' ? 'HM' : 'SB'}/${year}/${String(seq).padStart(4, '0')}`;

/** "hr 26-5d 1055" and "HR265D1055" are the same vehicle. */
export const vehicleKey = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, '');

export const vehiclePattern = (key: string) =>
  new RegExp(`^[^A-Za-z0-9]*${key.split('').join('[^A-Za-z0-9]*')}[^A-Za-z0-9]*$`, 'i');