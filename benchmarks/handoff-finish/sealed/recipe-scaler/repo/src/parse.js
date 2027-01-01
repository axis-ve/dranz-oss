import { QUANTITY, parseQuantity } from './quantity.js';
import { UNITS } from './units.js';

const LINE = new RegExp(`^(${QUANTITY})\\s+(.+)$`);

export function parseIngredient(line) {
  const match = line.trim().match(LINE);
  if (!match) return { quantity: null, unit: null, name: line.trim() };
  const [first, ...others] = match[2].split(/\s+/);
  const hasUnit = Object.hasOwn(UNITS, first) && others.length > 0;
  return {
    quantity: parseQuantity(match[1]),
    unit: hasUnit ? first : null,
    name: hasUnit ? others.join(' ') : match[2],
  };
}

export function parseRecipe(text) {
  const recipe = { title: 'Untitled', serves: null, ingredients: [] };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const header = line.match(/^(title|serves):\s*(.*)$/i);
    if (!header) recipe.ingredients.push(parseIngredient(line));
    else if (header[1].toLowerCase() === 'title') recipe.title = header[2];
    else recipe.serves = Number(header[2]);
  }
  if (!recipe.serves) throw new Error(`"${recipe.title}" has no serves: line`);
  return recipe;
}
