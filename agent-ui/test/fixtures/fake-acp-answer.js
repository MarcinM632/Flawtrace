// A tiny ACP agent that answers single questions like a model would (for the one-step path on your own agent, e.g.
// ChatGPT through Codex). Asks for a tool once, to prove the step denies it; then answers from the prompt.
const rl = require('readline').createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const waiting = new Map(); let nextReq = 500;
function answer(text) {
  if (/You build a product knowledge/.test(text)) {
    const facts = []; const re = /### \[(S\d+)\] [\w-]+: [^\n]*\n([\s\S]*?)(?=\n### \[S\d+\]|$)/g; let m;
    while ((m = re.exec(text))) { const line = m[2].split('\n').find((l) => l.trim().length >= 30); if (line) facts.push({ type: 'rule', text: line.trim().slice(0, 200), src: [m[1]] }); }
    return '```json\n' + JSON.stringify({ facts }) + '\n```';
  }
  if (/You write one document/.test(text)) return '## Rules\n' + text.split('\n').filter((l) => /^- .*\[S\d+\]/.test(l)).join('\n');
  if (/briefing/.test(text)) return 'Short briefing [S1].';
  return 'OK';
}
rl.on('line', async (line) => {
  const m = JSON.parse(line);
  if (m.id != null && !m.method) { const w = waiting.get(m.id); if (w) w(m.result); return; }
  if (m.method === 'initialize') return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  if (m.method === 'session/new') return send({ id: m.id, result: { sessionId: 's1' } });
  if (m.method === 'session/prompt') {
    const text = m.params.prompt[0].text;
    const id = nextReq++;
    const outcome = await new Promise((ok) => { waiting.set(id, ok); send({ id, method: 'session/request_permission', params: { sessionId: 's1', toolCall: { toolCallId: 't', title: 'Read file', kind: 'read' }, options: [{ optionId: 'a', name: 'Allow', kind: 'allow_once' }, { optionId: 'r', name: 'Reject', kind: 'reject_once' }] } }); });
    const denied = outcome.outcome.optionId !== 'a';
    send({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', messageId: 'x', content: { type: 'text', text: denied ? '' : 'TOOL WAS ALLOWED ' } } } });
    send({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', messageId: 'y', content: { type: 'text', text: answer(text) } } } });
    send({ id: m.id, result: { stopReason: 'end_turn' } });
  }
});
