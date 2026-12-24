/** Source build toolchains are independent of the GHC and Cabal selected by a project. */
export const haskellCheckToolRecipes = [
  { name: "ormolu", version: "0.8.1.1", ghc: "9.14.2", cabal: "3.16.1.0", targets: ["linux-arm64"] },
  { name: "hlint", version: "3.10", ghc: "9.12.4", cabal: "3.16.1.0", targets: ["linux-arm64", "darwin-arm64"] },
];

export function haskellCheckToolRecipe(tool: { name: string; version: string }, target: string) {
  return haskellCheckToolRecipes.find(
    (recipe) => recipe.name === tool.name && recipe.version === tool.version && recipe.targets.includes(target),
  );
}

export function haskellCheckToolBootstrap(recipe: (typeof haskellCheckToolRecipes)[number]) {
  return [
    { name: "ghc", version: recipe.ghc, source: `${recipe.name} Hackage build` },
    { name: "cabal", version: recipe.cabal, source: `${recipe.name} Hackage build` },
  ];
}
