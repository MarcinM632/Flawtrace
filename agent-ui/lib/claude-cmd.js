// How the Claude Code program is started: `claude` from the PATH, or the Node script named in QA_CLAUDE_CMD (its cli.js when
// it is not on the PATH, or a stand-in for the end-to-end tests). One place, so that no function of the app forgets it.
/** @param {string[]} args @returns {[string, string[]]} */
const claudeCommand = (args) => (process.env.QA_CLAUDE_CMD ? [process.execPath, [process.env.QA_CLAUDE_CMD, ...args]] : ['claude', args]);

module.exports = { claudeCommand };
