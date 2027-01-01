import { formatQuantity } from './quantity.js';

export function renderIngredient({ quantity, unit, name }) {
  return [quantity === null ? null : formatQuantity(quantity), unit, name].filter(Boolean).join(' ');
}

export function renderRecipe(recipe) {
  return [`${recipe.title} (serves ${recipe.serves})`, '', ...recipe.ingredients.map(renderIngredient)].join('\n');
}
