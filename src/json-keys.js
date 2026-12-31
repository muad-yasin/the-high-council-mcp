/**
 * True when a JSON text holds an object with the same key twice (decoded names compared, so an escaped spelling does not hide one). `JSON.parse` keeps the LATER value, which can erase an explicit
 * rejection (`{"meets": false, "meets": true}`) before any ambiguity check can run. Only called on text that already parsed.
 */
export function hasDuplicateKeys(json, relevant = () => true) {
  const stack = [];
  for (let i = 0; i < json.length; i++) {
    const ch = json[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < json.length && json[j] !== '"') { if (json[j] === '\\') j++; j++; }
      const top = stack[stack.length - 1];
      if (top?.keys && top.expectKey) {
        let name; try { name = JSON.parse(json.slice(i, j + 1)); } catch { name = json.slice(i, j + 1); }
        if (top.keys.has(name) && relevant(name, stack.length, stack[0].field)) return true;
        top.field = name;
        top.keys.add(name);
        top.expectKey = false;
      }
      i = j;
    } else if (ch === '{') stack.push({ keys: new Set(), expectKey: true });
    else if (ch === '[') stack.push({ keys: null, expectKey: false });
    else if (ch === '}' || ch === ']') stack.pop();
    else if (ch === ',' && stack[stack.length - 1]?.keys) stack[stack.length - 1].expectKey = true;
  }
  return false;
}
