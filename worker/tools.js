/**
 * Small local tools for questions a language model should not have to guess at.
 *
 * Arithmetic is parsed explicitly rather than passed to eval/Function. The
 * tools return null when the prompt is not an unambiguous tool request, so the
 * normal memory and research paths still own everything else.
 */

const MAX_EXPRESSION = 120;

function formatNumber(value) {
  if (!Number.isFinite(value)) return null;
  const rounded = Math.round(value * 1e6) / 1e6;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

function tokenizeExpression(expression) {
  const compact = String(expression).replace(/\s+/g, '');
  if (!compact || compact.length > MAX_EXPRESSION) return null;
  if (!/^[0-9.+\-*/%^()]+$/.test(compact)) return null;
  const tokens = compact.match(/\d+(?:\.\d+)?|\.\d+|[()+\-*/%^]/g);
  if (!tokens || tokens.join('') !== compact) return null;
  return tokens;
}

/** Recursive descent so an arithmetic prompt never reaches eval/Function. */
function evaluateExpression(expression) {
  const tokens = tokenizeExpression(expression);
  if (!tokens) return null;
  let index = 0;

  const peek = () => tokens[index];
  const take = () => tokens[index++];

  function primary() {
    const token = take();
    if (token === '(') {
      const value = sum();
      if (take() !== ')') throw new Error('unclosed');
      return value;
    }
    if (token === undefined || !/^(?:\\d|\\.)/.test(token)) throw new Error('number');
    const value = Number(token);
    if (!Number.isFinite(value)) throw new Error('number');
    return value;
  }

  function power() {
    const left = primary();
    if (peek() === '^') {
      take();
      return left ** unary();
    }
    return left;
  }

  // Unary signs bind less tightly than exponentiation: -2^2 is -(2^2),
  // while (-2)^2 remains 4. Exponents stay right-associative.
  function unary() {
    if (peek() === '+' || peek() === '-') {
      const operator = take();
      const value = unary();
      return operator === '-' ? -value : value;
    }
    return power();
  }

  function product() {
    let value = unary();
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const operator = take();
      const right = unary();
      if (operator === '*') value *= right;
      else if (operator === '/') value = right === 0 ? NaN : value / right;
      else value = right === 0 ? NaN : value % right;
    }
    return value;
  }

  function sum() {
    let value = product();
    while (peek() === '+' || peek() === '-') {
      const operator = take();
      const right = product();
      value = operator === '+' ? value + right : value - right;
    }
    return value;
  }

  try {
    const value = sum();
    if (index !== tokens.length || !Number.isFinite(value)) return null;
    return value;
  } catch {
    return null;
  }
}

function arithmeticAnswer(text) {
  const cleaned = text.trim().replace(/[?]+$/, '');
  const percent = cleaned.match(
    /^(?:what\s+is|calculate|compute|how\s+much\s+is)\s+(\d+(?:\.\d+)?)\s*(?:%|percent)\s*(off|of)\s+(-?\d+(?:\.\d+)?)$/i,
  );
  if (percent) {
    const rate = Number(percent[1]) / 100;
    const base = Number(percent[3]);
    const result = percent[2].toLowerCase() === 'off' ? base * (1 - rate) : base * rate;
    return {
      tool: 'percentage',
      answer: `${percent[1]}% ${percent[2].toLowerCase()} ${formatNumber(base)} is ${formatNumber(result)}.`,
    };
  }

  const expression = cleaned.match(
    /^(?:what\s+is|calculate|compute|how\s+much\s+is|solve)\s+(.+)$/i,
  );
  if (!expression) return null;
  const result = evaluateExpression(expression[1]);
  if (result === null) return null;
  return {
    tool: 'arithmetic',
    answer: `${expression[1].replace(/\s+/g, '')} is ${formatNumber(result)}.`,
  };
}

export const UNITS = {
  m: { dimension: 'length', factor: 1, label: 'metres' },
  meter: { dimension: 'length', factor: 1, label: 'metres' },
  meters: { dimension: 'length', factor: 1, label: 'metres' },
  metre: { dimension: 'length', factor: 1, label: 'metres' },
  metres: { dimension: 'length', factor: 1, label: 'metres' },
  km: { dimension: 'length', factor: 1000, label: 'kilometres' },
  kilometer: { dimension: 'length', factor: 1000, label: 'kilometres' },
  kilometers: { dimension: 'length', factor: 1000, label: 'kilometres' },
  kilometre: { dimension: 'length', factor: 1000, label: 'kilometres' },
  kilometres: { dimension: 'length', factor: 1000, label: 'kilometres' },
  cm: { dimension: 'length', factor: 0.01, label: 'centimetres' },
  centimeter: { dimension: 'length', factor: 0.01, label: 'centimetres' },
  centimeters: { dimension: 'length', factor: 0.01, label: 'centimetres' },
  mm: { dimension: 'length', factor: 0.001, label: 'millimetres' },
  mi: { dimension: 'length', factor: 1609.344, label: 'miles' },
  mile: { dimension: 'length', factor: 1609.344, label: 'miles' },
  miles: { dimension: 'length', factor: 1609.344, label: 'miles' },
  ft: { dimension: 'length', factor: 0.3048, label: 'feet' },
  foot: { dimension: 'length', factor: 0.3048, label: 'feet' },
  feet: { dimension: 'length', factor: 0.3048, label: 'feet' },
  in: { dimension: 'length', factor: 0.0254, label: 'inches' },
  inch: { dimension: 'length', factor: 0.0254, label: 'inches' },
  inches: { dimension: 'length', factor: 0.0254, label: 'inches' },
  yd: { dimension: 'length', factor: 0.9144, label: 'yards' },
  yard: { dimension: 'length', factor: 0.9144, label: 'yards' },
  yards: { dimension: 'length', factor: 0.9144, label: 'yards' },
  kg: { dimension: 'mass', factor: 1000, label: 'kilograms' },
  kilogram: { dimension: 'mass', factor: 1000, label: 'kilograms' },
  kilograms: { dimension: 'mass', factor: 1000, label: 'kilograms' },
  g: { dimension: 'mass', factor: 1, label: 'grams' },
  gram: { dimension: 'mass', factor: 1, label: 'grams' },
  grams: { dimension: 'mass', factor: 1, label: 'grams' },
  mg: { dimension: 'mass', factor: 0.001, label: 'milligrams' },
  lb: { dimension: 'mass', factor: 453.59237, label: 'pounds' },
  lbs: { dimension: 'mass', factor: 453.59237, label: 'pounds' },
  pound: { dimension: 'mass', factor: 453.59237, label: 'pounds' },
  pounds: { dimension: 'mass', factor: 453.59237, label: 'pounds' },
  oz: { dimension: 'mass', factor: 28.349523125, label: 'ounces' },
  ounce: { dimension: 'mass', factor: 28.349523125, label: 'ounces' },
  ounces: { dimension: 'mass', factor: 28.349523125, label: 'ounces' },
  l: { dimension: 'volume', factor: 1000, label: 'litres' },
  litre: { dimension: 'volume', factor: 1000, label: 'litres' },
  litres: { dimension: 'volume', factor: 1000, label: 'litres' },
  liter: { dimension: 'volume', factor: 1000, label: 'litres' },
  liters: { dimension: 'volume', factor: 1000, label: 'litres' },
  ml: { dimension: 'volume', factor: 1, label: 'millilitres' },
  milliliter: { dimension: 'volume', factor: 1, label: 'millilitres' },
  milliliters: { dimension: 'volume', factor: 1, label: 'millilitres' },
  gal: { dimension: 'volume', factor: 3785.411784, label: 'US gallons' },
  gallon: { dimension: 'volume', factor: 3785.411784, label: 'US gallons' },
  gallons: { dimension: 'volume', factor: 3785.411784, label: 'US gallons' },
  s: { dimension: 'time', factor: 1, label: 'seconds' },
  sec: { dimension: 'time', factor: 1, label: 'seconds' },
  seconds: { dimension: 'time', factor: 1, label: 'seconds' },
  min: { dimension: 'time', factor: 60, label: 'minutes' },
  minute: { dimension: 'time', factor: 60, label: 'minutes' },
  minutes: { dimension: 'time', factor: 60, label: 'minutes' },
  h: { dimension: 'time', factor: 3600, label: 'hours' },
  hr: { dimension: 'time', factor: 3600, label: 'hours' },
  hour: { dimension: 'time', factor: 3600, label: 'hours' },
  hours: { dimension: 'time', factor: 3600, label: 'hours' },
  day: { dimension: 'time', factor: 86400, label: 'days' },
  days: { dimension: 'time', factor: 86400, label: 'days' },
  kb: { dimension: 'data', factor: 1000, label: 'kilobytes' },
  mb: { dimension: 'data', factor: 1e6, label: 'megabytes' },
  gb: { dimension: 'data', factor: 1e9, label: 'gigabytes' },
  tb: { dimension: 'data', factor: 1e12, label: 'terabytes' },
};

const TEMPERATURE = {
  c: { label: '°C', toBase: (value) => value, fromBase: (value) => value },
  celsius: { label: '°C', toBase: (value) => value, fromBase: (value) => value },
  f: { label: '°F', toBase: (value) => ((value - 32) * 5) / 9, fromBase: (value) => (value * 9) / 5 + 32 },
  fahrenheit: { label: '°F', toBase: (value) => ((value - 32) * 5) / 9, fromBase: (value) => (value * 9) / 5 + 32 },
  k: { label: 'K', toBase: (value) => value - 273.15, fromBase: (value) => value + 273.15 },
  kelvin: { label: 'K', toBase: (value) => value - 273.15, fromBase: (value) => value + 273.15 },
};

const IRREGULAR_SINGULAR = { feet: 'foot', inches: 'inch' };

function unitLabel(label, amount) {
  if (Math.abs(amount) !== 1) return label;
  return IRREGULAR_SINGULAR[label] || label.replace(/s$/, '');
}

function conversionAnswer(text) {
  const match = text
    .trim()
    .match(
      /^(?:(?:convert|change|what\s+is)\s+)?(-?\d+(?:\.\d+)?)\s*([a-z°]+)\s+(?:to|into|in)\s+([a-z°]+)\s*[?.!]?$/i,
    );
  if (!match) return null;
  const amount = Number(match[1]);
  const fromKey = match[2].toLowerCase().replace(/^°/, '');
  const toKey = match[3].toLowerCase().replace(/^°/, '');
  if (!Number.isFinite(amount)) return null;

  if (TEMPERATURE[fromKey] && TEMPERATURE[toKey]) {
    const result = TEMPERATURE[toKey].fromBase(TEMPERATURE[fromKey].toBase(amount));
    return {
      tool: 'conversion',
      answer: `${formatNumber(amount)} ${TEMPERATURE[fromKey].label} is ${formatNumber(result)} ${TEMPERATURE[toKey].label}.`,
    };
  }

  const from = UNITS[fromKey];
  const to = UNITS[toKey];
  if (!from || !to || from.dimension !== to.dimension) return null;
  const result = (amount * from.factor) / to.factor;
      return {
      tool: 'conversion',
      answer: `${formatNumber(amount)} ${unitLabel(from.label, amount)} is ${formatNumber(result)} ${unitLabel(to.label, result)}.`,
    };
}

function wordCountAnswer(text) {
  const match = text.trim().match(/^(?:count|how\s+many)\s+(?:the\s+)?words?\s+(?:in|of)\s+(.+)$/i);
  if (!match) return null;
  const body = match[1].replace(/^["“”']|["“”']$/g, '').trim();
  if (!body) return null;
  const words = body.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || [];
  const characters = body.replace(/\s/g, '').length;
  const sentences = (body.match(/[.!?]+(?:\s|$)/g) || []).length || 1;
  return {
    tool: 'word-count',
    answer: `${words.length} words, ${characters} characters and ${sentences} sentence${sentences === 1 ? '' : 's'}.`,
  };
}

/** Returns a local tool answer, or null when the prompt is not a tool request. */
export function toolReply(prompt) {
  const text = String(prompt || '').trim();
  if (!text || text.length > 600) return null;
  return arithmeticAnswer(text) || conversionAnswer(text) || wordCountAnswer(text);
}
