/** Russian company INN (10 digits) with its checksum. */
export function isValidInn(inn: string): boolean {
  if (!/^\d{10}$/.test(inn)) return false;
  const w = [2, 4, 10, 3, 5, 9, 4, 6, 8];
  const sum = w.reduce((s, k, i) => s + k * Number(inn[i]), 0);
  return (sum % 11) % 10 === Number(inn[9]);
}
