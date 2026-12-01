const IDENTIFIER_PATTERNS = [
  /::/,
  /^urn:/i,
  /^hw[0-9a-z]{8,}$/i,
  /^[0-9a-f]{8}-[0-9a-f]{4}-/i,
  /^[0-9a-f]{16,}$/i,
]

export function looksLikeIdentifier(v) {
  const s = String(v ?? "").trim()
  if (!s) return false
  return IDENTIFIER_PATTERNS.some((re) => re.test(s))
}
