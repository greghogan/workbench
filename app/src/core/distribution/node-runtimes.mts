/** Runtime floors are independent of the selected development Node. */
export const minimumBootstrapNode = "18.20.8";
export const minimumCliNode = "22.23.3";

export function supportsCliNode(version: string) {
  return atLeast(version, minimumCliNode);
}
export function supportsBootstrapNode(version: string) {
  return atLeast(version, minimumBootstrapNode);
}
function atLeast(version: string, floor: string): boolean {
  if (!/^v?\d+\.\d+\.\d+$/.test(version)) return false;
  const parts = version.replace(/^v/, "").split(".").map(Number);
  if (!parts.every(Number.isSafeInteger)) return false;
  for (const [index, minimum] of floor.split(".").map(Number).entries()) {
    const actual = parts[index] ?? 0;
    if (actual !== minimum) return actual > minimum;
  }
  return true;
}
