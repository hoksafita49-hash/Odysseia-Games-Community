export function isCI(value) {
  return /^(?:true|1)$/i.test(value?.trim() ?? "");
}
