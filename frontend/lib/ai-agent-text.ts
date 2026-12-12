export function cleanJsonText(value: string) {
  return value.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
}

function extractMalformedMessage(value: string) {
  const marker = /["']message["']\s*:\s*["']/i.exec(value);
  if (!marker || marker.index < 0) return '';

  const start = marker.index + marker[0].length;
  let escaped = false;
  let end = value.length;
  for (let index = start; index < value.length; index += 1) {
    const character = value[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === '\\') {
      escaped = true;
      continue;
    }
    if (character === '"') {
      end = index;
      break;
    }
  }

  return value.slice(start, end)
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\');
}

function normalizeUserText(value: string) {
  return value
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\*\*([\s\S]*?)\*\*/g, '$1')
    .replace(/^\s*-\s+/gm, '• ')
    .trim();
}

export function cleanDisplayText(value: string) {
  let current = cleanJsonText(value);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const parsed: unknown = JSON.parse(current);
      if (typeof parsed === 'string') {
        current = cleanJsonText(parsed);
        continue;
      }
      if (parsed && typeof parsed === 'object' && typeof (parsed as Record<string, unknown>).message === 'string') {
        current = cleanJsonText((parsed as Record<string, string>).message);
        continue;
      }
    } catch {
      const extracted = extractMalformedMessage(current);
      if (extracted && extracted !== current) {
        current = cleanJsonText(extracted);
        continue;
      }
    }
    break;
  }
  return normalizeUserText(current.replace(/^["']|["']$/g, ''));
}

export function extractAmountText(message: string) {
  const withoutAddress = message.replace(/\b0x[a-fA-F0-9]{40}\b/g, ' ');
  const match = withoutAddress.match(/(?<![\w.])(?:0?\.\d+|\d+(?:\.\d+)?)(?=[A-Za-z]|[^0-9.]|$)/);
  return match?.[0] || '';
}
