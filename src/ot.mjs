/** Small ShareJS text-OT patch, indexed in UTF-16 as used by the native editor. */
export function textPatch(before, after) {
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  if (start > 0 && /[\uD800-\uDBFF]/.test(before[start - 1])) start--
  let endBefore = before.length, endAfter = after.length
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) { endBefore--; endAfter-- }
  if (endBefore < before.length && /[\uDC00-\uDFFF]/.test(before[endBefore])) { endBefore++; endAfter++ }
  const op = []
  if (endBefore > start) op.push({ p: start, d: before.slice(start, endBefore) })
  if (endAfter > start) op.push({ p: start, i: after.slice(start, endAfter) })
  return op
}
