/** The state of a Git checkout, and checkpoints of its files that can be compared and restored. */
export * from "../checkpoints.js";
export { configuredRepoHooksPaths, filterCheckoutSnapshot, getActiveBranch, inspectCheckout } from "../git.js";
export { allowPrograms, findProgram, projectPrograms, safeGit, safeGitEnv, safeGitSync, type GitOptions, type GitResult, type ProjectProgram } from "../safe-git.js";
