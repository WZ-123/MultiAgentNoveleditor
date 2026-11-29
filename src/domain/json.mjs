// Match the JSON wire and disk representation. Missing optional values stay missing.
export function strictCloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

export function cloneJson(value) {
  return value == null ? value : strictCloneJson(value);
}
