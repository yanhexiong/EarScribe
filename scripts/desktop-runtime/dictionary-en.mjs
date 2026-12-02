import { readFile } from 'node:fs/promises';

const assets = new URL('../assets/dictionary-en/', import.meta.url);
const [aff, dic] = await Promise.all([
  readFile(new URL('index.aff', assets)),
  readFile(new URL('index.dic', assets)),
]);

export default { aff, dic };
