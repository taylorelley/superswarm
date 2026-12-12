// @ts-check
/**
 * The broker–node wire protocol's version. A node sends it on every request
 * in the `x-superswarm-protocol` header; a broker answers a different one
 * with 426 and the command that installs a matching superswarm.
 */
export const PROTOCOL = 1;
export const PROTOCOL_HEADER = 'x-superswarm-protocol';
/** The port `superswarm invite` binds when none is given. */
export const DEFAULT_PORT = 7420;

/** The command that runs a node on superswarm `version`. @param {string} version */
export const upgradeCommand = (version) => `npx github:taylorelley/superswarm#v${version} node`;
