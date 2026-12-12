import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanDisplayText, extractAmountText } from '../lib/ai-agent-text.ts';

test('cleans the exact live nested JSON testing-advice response', () => {
  const liveResponse = '{"type":"info","message":"Aapka current balance 0.875550294651667 POL hai. Agar aap 0.0254 POL send karte hain...\\n\\n**Testing ke liye recommended amount:**\\n- Start with 0.01 - 0.02 POL..."}';
  const cleaned = cleanDisplayText(liveResponse);

  assert.match(cleaned, /Aapka current balance/);
  assert.match(cleaned, /Testing ke liye recommended amount/);
  assert.doesNotMatch(cleaned, /[{}]/);
  assert.doesNotMatch(cleaned, /"type"|"message"/);
  assert.doesNotMatch(cleaned, /\\n|\*\*/);
  assert.match(cleaned, /• Start with 0\.01 - 0\.02 POL/);
  console.log('JSON CLEANUP OUTPUT:', cleaned);
});

test('extracts amount when send is attached without a space', () => {
  assert.equal(extractAmountText('0.01987send karunga'), '0.01987');
  assert.equal(extractAmountText('0.01987 send karunga'), '0.01987');
  assert.equal(extractAmountText('0.01987POL bhejunga'), '0.01987');
  assert.equal(extractAmountText('0.01987 POL bhejunga'), '0.01987');
});
