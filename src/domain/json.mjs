// Match the JSON wire and disk representation. Missing optional values stay missing.
export function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}
