declare module 'nspell' {
  interface Dictionary {
    aff: string | Uint8Array;
    dic: string | Uint8Array;
  }

  interface SpellChecker {
    correct(word: string): boolean;
    suggest(word: string): string[];
  }

  function nspell(dictionary: Dictionary): SpellChecker;
  export default nspell;
}
