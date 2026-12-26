// Synthetic build for the isolated, offline test worker.
export const enrolled = true;
const holders = new Map();
export const provide = (dir, read) => holders.set(dir, read);
export const access = dir => holders.get(dir)?.();
