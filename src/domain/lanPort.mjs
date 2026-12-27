export const DEFAULT_PORT = 8788;
export const MIN_PORT = 1024;
export const MAX_PORT = 65535;

export function normalizeLanPort(value) {
  const port = Number(value);
  return Number.isFinite(port) ? Math.min(MAX_PORT, Math.max(MIN_PORT, Math.trunc(port))) : DEFAULT_PORT;
}
