// OZ-014 - shared pluralisation helper: plural(1, 'run') -> "1 run", plural(2, 'run') -> "2 runs".
/** @param {number|string} n @param {string} word @param {string} [many] */
export const plural = (n, word, many = word + 's') => `${n} ${Number(n) === 1 ? word : many}`;
