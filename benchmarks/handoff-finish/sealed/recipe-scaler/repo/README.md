# Recipe scaler

Recipes are small text files: a `title:` line, a `serves:` line, then one
ingredient per line.

    node bin/recipes.js show recipes/pancakes.txt
    node bin/recipes.js scale recipes/pancakes.txt 10
    node bin/recipes.js shop 10 recipes/pancakes.txt recipes/leek-soup.txt

Run the tests with `npm test`.
