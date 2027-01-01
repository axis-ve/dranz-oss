// Splits ["north", "--note", "hi"] into positional words and --name value pairs.
export function parseArgs(argv) {
  const words = [];
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) {
      words.push(argv[i]);
      continue;
    }
    const name = argv[i].slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value`);
    options[name] = value;
    i += 1;
  }
  return { words, options };
}
