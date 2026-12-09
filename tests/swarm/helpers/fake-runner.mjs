/**
 * A stand-in for the OpenCode runner. `behaviour(req, n)` acts in
 * `req.directory` (write files, commit) and returns the reply text, or an
 * object `{ text, outcome }`. `n` counts calls from 0.
 */
export const createFakeRunner = (behaviour) => {
  const calls = [];
  const interrupted = [];
  let sessions = 0;
  return {
    calls,
    interrupted,
    run: async (req) => {
      const n = calls.length;
      calls.push(req);
      if (req.signal?.aborted) throw req.signal.reason;
      const out = await behaviour(req, n);
      const { text, outcome = 'succeeded' } = typeof out === 'string' ? { text: out } : out;
      return {
        sessionID: req.sessionID ?? `ses_fake_${++sessions}`,
        text,
        outcome,
        costUsd: 0.01,
        inputTokens: 10,
        outputTokens: 5,
        model: 'fake/model',
      };
    },
    interrupt: async (id) => {
      interrupted.push(id);
    },
  };
};
