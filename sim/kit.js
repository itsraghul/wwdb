// Shared parts of the simulated platforms. Runs in Node and in the browser, with no dependencies.
//
// A simulator answers the same HTTPS calls as the real platform, from its documentation. It is
// not the real platform: passing against it proves our logic, not the platform's behaviour.

// Time that only moves when something waits, so hours of rate limits take no real time.
export function virtualClock(start = Date.UTC(2026, 11, 29, 12)) {
  let t = start;
  return { now: () => t, sleep: async ms => { t += ms; }, advance: ms => { t += ms; } };
}
export const realClock = { now: () => Date.now(), sleep: ms => new Promise(r => setTimeout(r, ms)) };

// Repeatable random numbers from 0 up to 1.
export function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = Math.imul(s ^ (s >>> 15), 1 | s);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

export const reply = (status, data, headers = {}) => new Response(
  data === undefined || data === null || status === 204 ? null : typeof data === 'string' ? data : JSON.stringify(data),
  { status, headers: { 'Content-Type': typeof data === 'string' ? 'text/plain' : 'application/json', ...headers } });

// A sliding-window limit: take() is false once `limit` requests happened within `windowMs`.
export function rateLimit(clock, limit, windowMs) {
  let times = [];
  return { take() {
    const now = clock.now();
    times = times.filter(t => t > now - windowMs);
    if (times.length >= limit) return false;
    times.push(now);
    return true;
  } };
}

// Builds a simulator.
//   serves   address prefixes it answers, such as ['https://api.trello.com/1/']
//   route    async (request, sim) => Response, where request is
//            { method, url: URL, path, query: URLSearchParams, headers: Headers, body: string, json(), form() }
//   state    plain JSON holding everything the platform stores, so it can be saved and reloaded
//   view     (state) => [{ id, name, kind, items: [string] }], what a person would see
//   tamper   (state, kind, containerId) => boolean, where kind is 'move', 'remove' or 'edit'
//   onState  (state) => void, told when sim.state is replaced, for simulators that keep a reference to it
//   refuse   (status) => Response, the platform's own error body for an injected status
export function createSim({ name, serves, route, state, view = () => [], tamper = () => false, refuse, onState = () => {}, clock = realClock, latency = 120, token = 'sim-token' }) {
  let failures = [], chaos = null, active = 0;
  const sim = {
    name, serves, clock, token,
    get state() { return state; },
    set state(next) { state = next; onState(next); },
    revoked: false, busiest: 0, log: [],
    matches: url => serves.some(prefix => String(url).startsWith(prefix)),
    // What happens to the next requests, in order: null works normally, a number is an error status,
    // 'drop' never arrives, 'drop after' arrives and is applied but the reply is lost.
    fail(...steps) { failures = steps; },
    // Random trouble from a seed: { seed, rate, kinds }. Pass null to stop.
    chaos(options) { chaos = options && { kinds: ['drop', 'drop after', 429, 500], rate: 0.05, ...options, random: seeded(options.seed ?? 1) }; },
    view: () => view(sim.state),
    tamper: (kind, containerId) => tamper(sim.state, kind, containerId),
    async fetch(address, { method = 'GET', headers = {}, body } = {}) {
      const url = new URL(address), text = body === undefined || body === null ? '' : String(body);
      const request = {
        method: method.toUpperCase(), url, path: url.pathname, query: url.searchParams, headers: new Headers(headers), body: text,
        json: () => JSON.parse(text || '{}'), form: () => Object.fromEntries(new URLSearchParams(text)),
      };
      const entry = { method: request.method, path: request.path, status: 0 };
      sim.log.push(entry);
      sim.busiest = Math.max(sim.busiest, ++active);
      try {
        await clock.sleep(latency);
        const trouble = failures.length ? failures.shift()
          : chaos && chaos.random() < chaos.rate ? chaos.kinds[Math.floor(chaos.random() * chaos.kinds.length)] : null;
        if (trouble === 'drop') throw new TypeError('Failed to fetch');
        if (typeof trouble === 'number') {
          entry.status = trouble;
          return refuse?.(trouble) ?? reply(trouble, { error: { message: 'Simulated trouble' } });
        }
        const response = await route(request, sim);
        entry.status = response.status;
        if (trouble === 'drop after') throw new TypeError('Failed to fetch');
        return response;
      } finally { active--; }
    },
  };
  return sim;
}
