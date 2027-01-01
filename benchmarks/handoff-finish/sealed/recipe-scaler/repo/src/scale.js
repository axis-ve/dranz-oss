export function scaleRecipe(recipe, people) {
  const factor = people / recipe.serves;
  return {
    ...recipe,
    serves: people,
    ingredients: recipe.ingredients.map((item) => ({
      ...item,
      quantity: item.quantity === null ? null : item.quantity * factor,
    })),
  };
}
