import test from 'node:test';
import assert from 'node:assert/strict';
import { parseIngredient, parseRecipe } from '../src/parse.js';
import { scaleRecipe } from '../src/scale.js';
import { renderRecipe } from '../src/render.js';

test('quantity, unit and name', () => {
  assert.deepEqual(parseIngredient('200 g flour'), { quantity: 200, unit: 'g', name: 'flour' });
});

test('mixed fractions', () => {
  assert.equal(parseIngredient('1 1/2 tsp cumin').quantity, 1.5);
});

test('a line without a number is just a name', () => {
  assert.equal(parseIngredient('black pepper').quantity, null);
});

test('serves is required', () => {
  assert.throws(() => parseRecipe('title: X\n1 egg'), /serves/);
});

test('scaling multiplies every quantity', () => {
  const recipe = parseRecipe('title: T\nserves: 4\n2 eggs\n100 g oats\nhoney');
  assert.equal(renderRecipe(scaleRecipe(recipe, 6)), 'T (serves 6)\n\n3 eggs\n150 g oats\nhoney');
});
