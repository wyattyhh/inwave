// Property mangling for production bundles: shorten underscore-prefixed
// internal properties (three.js private fields) while preserving the
// __inwave* review/capture hooks that external tooling reads from the page.
export const MANGLE_PROPS = /^_/;
export const RESERVE_PROPS = /^__inwave/;
export const PROP_MANGLE_OPTIONS = { mangleProps: MANGLE_PROPS, reserveProps: RESERVE_PROPS };
