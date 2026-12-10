/**
 * Secret-shaped text redaction for anything the model or a log line will see.
 *
 * This is a last line of defence, not a guarantee: the bridge never carries
 * credentials, and prompts must not be pasted with them. It removes the shapes
 * that most often leak into transcripts.
 */
const PATTERNS = [
  [/\b(sk-[A-Za-z0-9_-]{12,})/g, 'sk-***'],
  [/\b(gho_|ghp_|ghu_|ghs_|github_pat_)[A-Za-z0-9_]{8,}/g, '$1***'],
  [/\b(xox[abprs]-[A-Za-z0-9-]{8,})/g, 'xox*-***'],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1***'],
  [/\b(eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})/g, 'eyJ***'],
  [/(-----BEGIN [A-Z ]*PRIVATE KEY-----)[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----)/g, '$1 *** $2'],
  [/\b(password|passwd|token|secret|api[_-]?key)\s*[=:]\s*["']?[^\s"',]{6,}/gi, '$1=***'],
]

/**
 * @param {unknown} value
 * @returns {unknown} the same shape with secret-shaped strings replaced
 */
export function redact(value) {
  if (typeof value === 'string') return redactText(value)
  if (Array.isArray(value)) return value.map(redact)
  if (value && typeof value === 'object') {
    const result = {}
    for (const [key, entry] of Object.entries(value)) result[key] = redact(entry)
    return result
  }
  return value
}

/** @param {string} text */
export function redactText(text) {
  let output = String(text)
  for (const [pattern, replacement] of PATTERNS) output = output.replace(pattern, replacement)
  return output
}
