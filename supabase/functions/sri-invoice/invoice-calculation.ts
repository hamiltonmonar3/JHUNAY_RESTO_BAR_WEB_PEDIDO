export function separateIncludedVat(grossCents: number): {
  baseCents: number;
  taxCents: number;
} {
  if (!Number.isSafeInteger(grossCents) || grossCents < 0) {
    throw new Error(
      "El subtotal con IVA debe ser un monto válido en centavos.",
    );
  }
  const baseCents = Math.round(grossCents / 1.15);
  return { baseCents, taxCents: grossCents - baseCents };
}
