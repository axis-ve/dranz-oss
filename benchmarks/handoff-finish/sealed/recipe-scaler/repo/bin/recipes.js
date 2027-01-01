#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseRecipe } from '../src/parse.js';
import { scaleRecipe } from '../src/scale.js';
import { renderRecipe } from '../src/render.js';
import { shoppingList } from '../src/shopping.js';

const read = (file) => parseRecipe(readFileSync(file, 'utf8'));
const people = (text) => {
  const n = Number(text);
  if (!Number.isInteger(n) || n < 1) throw new Error('number of people must be a whole number');
  return n;
};

const [command, ...args] = process.argv.slice(2);

try {
  if (command === 'show') console.log(renderRecipe(read(args[0])));
  else if (command === 'scale') console.log(renderRecipe(scaleRecipe(read(args[0]), people(args[1]))));
  else if (command === 'shop') {
    const [count, ...files] = args;
    if (!files.length) throw new Error('usage: shop <people> <recipe file>...');
    console.log(shoppingList(files.map(read), people(count)));
  } else {
    console.log('commands: show, scale, shop');
    process.exitCode = command ? 1 : 0;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
