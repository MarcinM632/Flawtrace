// The port of a server that a test starts. The system gives numbers from 32768 up to outgoing connections, so one of
// those can be taken at any moment. Test files run side by side: each process has numbers of its own.
let n = 0;
const port = () => 20000 + ((process.pid + 1500 * n++) % 12000);
module.exports = { port };
