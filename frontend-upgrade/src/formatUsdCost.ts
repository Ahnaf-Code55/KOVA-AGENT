const money = new Intl.NumberFormat(undefined, {
  style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6,
});

export function formatUsdCost(amount: number): string {
  if (!Number.isFinite(amount)) return '\u2014';
  return amount > 0 && amount < 0.000001 ? `<${money.format(0.000001)}` : money.format(amount);
}
