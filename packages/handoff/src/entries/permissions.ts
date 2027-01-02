/** The permission gate alone, without the database. */
export { classifyToolAction, commandOf, runsCommand, type ActionClassification, type ClassifyActionInput } from "../classify.js";
export { checkCommand, type CommandCheck } from "../command-check.js";
export { defaultShell, gateReady, plainWords, quoteFor, showHidden, splitLine, type CommandShell } from "../command-shell.js";
export { agentOwnDirsForProject, encodeAgentProjectSlug, findSensitivePath, globCanMatchSensitive, globToRegExp, isInside, onOtherComputer, physicalPath, sensitiveFilesIn, staysInside } from "../path-scope.js";
export { assertNoSymlinkEscape, openRegularFile, openRegularFileInside, readRegularFileInside, writeRegularFileInside } from "../safe-fs.js";
export * from "../permissions.js";
export * from "../policy-approvals.js";
export { isDeniedPath, loadRepoPolicy, matchesPathPattern, readPolicyFile, REPO_POLICY_FILENAME, type PolicyWishes } from "../policy-file.js";
export * from "../policy-rules.js";
