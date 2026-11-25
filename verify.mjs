/**
 * Offline checks for the bundle's routing rule and `/review-model` command.
 * Run: node verify.mjs
 *
 * The harness below reproduces the one Cordis behaviour this bundle depends on:
 * `waterfall` hands every listener the *same* options object, `next()` continues
 * with that same object, and `ctx.llm.stream()` re-enters the whole chain. That
 * is why a rewrite is a re-dispatch, and why the re-entrancy guard matters.
 */
import assert from 'node:assert/strict';
import { apply, currentRoute, isReviewCall, resolveRoute, reroute } from './index.js';

const SYSTEM = 'REVIEW_POLICY\nYou are the final authorization reviewer ...';
const USER_TEXT = 'ENVIRONMENT\n{"cwd":"C:/repo"}\n\nPROJECT_INSTRUCTIONS\n[]\n\nFILTERED_HISTORY\n[]\n\nPENDING_ACTION\n{}';

/** A reviewer request exactly as `dsh-experimental-auto-review` builds it. */
function reviewOptions(extra = {}) {
	return Object.freeze({
		provider: 'primary',
		model: 'session-model',
		system: SYSTEM,
		messages: [{ role: 'user', content: [{ type: 'text', text: USER_TEXT }] }],
		temperature: 0,
		signal: AbortSignal.abort(),
		...extra
	});
}

/** A plain agent-loop request: same provider/model, but a real session step. */
function agentOptions() {
	return {
		provider: 'primary',
		model: 'session-model',
		sessionId: 'session-1',
		system: 'You are a coding agent.',
		messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }]
	};
}

/**
 * The reviewer request as shipped 0.2.2+ builds it: an explicit
 * `purpose: 'auto-review'`, the owning session id, and one JSON message per
 * retained history entry (the first still starts with ENVIRONMENT).
 */
function reviewOptionsSince022(extra = {}) {
	return Object.freeze({
		provider: 'primary',
		model: 'session-model',
		system: SYSTEM,
		messages: [
			{ role: 'user', content: [{ type: 'text', text: USER_TEXT }] },
			{ role: 'user', content: [{ type: 'text', text: '{"kind":"history","content":"an earlier message"}' }] }
		],
		temperature: 0,
		sessionId: 'session-1',
		purpose: 'auto-review',
		signal: AbortSignal.abort(),
		...extra
	});
}

/** Another hand-built auxiliary call (mneme dream, extractor, ...). */
function auxOptions() {
	return {
		provider: 'primary',
		model: 'session-model',
		system: 'MEMORY_SUMMARY\nSummarize the following entries.',
		messages: [{ role: 'user', content: [{ type: 'text', text: 'payload without the reviewer sections' }] }]
	};
}

/**
 * Build a stub Host context with Cordis waterfall semantics.
 * @param config - the row config handed to `apply`.
 * @param options - `entryConfig` (initial `/review-model` state) and `dropEntry`.
 */
function harness(config, options = {}) {
	const listeners = [];
	const adapterCalls = [];
	const commands = [];
	const edits = [];
	const logs = [];
	const entry = { options: { id: 'auto-review-model', config: structuredClone(options.entryConfig ?? config ?? {}) } };

	function makeStream() {
		return (async function* () {
			yield { type: 'finish', reason: { kind: 'stop' } };
		})();
	}

	function dispatch(payload) {
		let index = 0;
		const next = () => {
			const listener = listeners[index++];
			if (listener === undefined) {
				adapterCalls.push(payload);
				return makeStream();
			}
			return listener(payload, next);
		};
		return next();
	}

	const ctx = {
		on(event, handler) {
			assert.equal(event, 'llm/stream');
			listeners.push(handler);
			return () => {};
		},
		effect: (fn) => fn(),
		logger: { info: (line) => logs.push(line), warn: (line) => logs.push(line) },
		inject(dependencies, callback) {
			callback(ctx);
		},
		llm: {
			stream: (payload) => dispatch(payload),
			listProviders: () => [
				{ id: 'primary', name: 'Primary' },
				{ id: 'cheap', name: 'Cheap' }
			],
			listModels: async (provider) => (provider === 'primary' ? [
				{ provider: 'primary', id: 'session-model', name: 'Session Model' },
				{ provider: 'primary', id: 'review-model', name: 'Review Model' }
			] : [{ provider: 'cheap', id: 'tiny', name: 'tiny' }]),
			resolveModelInfo: async (provider, model) => {
				if (provider === 'primary' && (model === 'review-model' || model === 'session-model')) return {};
				if (provider === 'cheap' && model === 'tiny') return {};
				throw new Error(`unknown model ${provider}/${model}`);
			}
		},
		commands: {
			register(definition) {
				commands.push(definition);
				return () => {};
			}
		},
		configEditor: {
			entries: () => (options.dropEntry === true ? [] : [entry]),
			async edit(target, change) {
				assert.equal(target, entry);
				const next = change(structuredClone(target.options.config ?? {}), {});
				edits.push(structuredClone(next));
				target.options.config = next;
			}
		}
	};
	return { ctx, entry, config, adapterCalls, commands, edits, logs, dispatch, makeStream };
}

/** Consume a stream so the adapter generator is actually entered. */
async function drain(stream) {
	const chunks = [];
	for await (const chunk of stream) chunks.push(chunk);
	return chunks;
}

// --- the routing rule -------------------------------------------------------

assert.equal(resolveRoute(undefined), undefined, 'no config means no override');
assert.equal(resolveRoute({}), undefined, 'an empty config means no override');
assert.deepEqual(resolveRoute({ model: 'm' }), { model: 'm' }, 'a model-only override is valid');
assert.deepEqual(
	resolveRoute({ provider: 'p', model: 'm', reasoningEffort: 'low', maxTokens: 8192 }),
	{ provider: 'p', model: 'm', reasoningEffort: 'low', maxTokens: 8192 },
	'all four keys are accepted'
);
assert.throws(() => resolveRoute({ modle: 'm' }), /unknown config key/, 'typos are rejected');
assert.throws(() => resolveRoute({ provider: 'p' }), /needs a model/, 'a provider alone is rejected');
assert.equal(resolveRoute({ model: '' }), undefined, 'an empty model means "follow the session"');
assert.equal(resolveRoute({ provider: '', model: '' }), undefined, 'empty strings mean "not set"');
assert.equal(resolveRoute({ maxTokens: 0 }), undefined, 'a zero budget means "use the model default"');
assert.throws(() => resolveRoute({ maxTokens: -1 }), /positive integer/, 'a negative budget is rejected');
assert.throws(() => resolveRoute({ maxTokens: 1.5 }), /positive integer/, 'a fractional budget is rejected');
assert.throws(() => resolveRoute(['model']), /must be an object/, 'an array is rejected');

/** A cosmokit-shaped volatile reference over one mutable snapshot. */
function volatileOf(value) {
	let current = value;
	return {
		get: () => current,
		replace: (next) => {
			current = next;
		}
	};
}

{
	const model = volatileOf('review-model');
	const config = { provider: volatileOf(''), model, reasoningEffort: volatileOf(''), maxTokens: volatileOf(0) };
	assert.deepEqual(currentRoute(config), { model: 'review-model' }, 'volatile references are read through');

	model.replace('other-model');
	assert.deepEqual(currentRoute(config), { model: 'other-model' }, 'a replaced snapshot is picked up on the next read');

	model.replace('');
	assert.equal(currentRoute(config), undefined, 'clearing the reference returns to the session model');
}

assert.equal(isReviewCall(reviewOptions()), true, 'the legacy shipped reviewer request is recognised');
assert.equal(isReviewCall(reviewOptionsSince022()), true, 'the 0.2.2 reviewer (purpose + sessionId) is recognised');
assert.equal(
	isReviewCall(reviewOptionsSince022({ sessionId: undefined, messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }] })),
	true,
	'the purpose marker alone identifies the reviewer, whatever the payload looks like'
);
assert.equal(isReviewCall(agentOptions()), false, 'a session step is not a review');
assert.equal(isReviewCall(auxOptions()), false, 'another auxiliary call is not a review');
assert.equal(isReviewCall(reviewOptions({ sessionId: 'session-1' })), false, 'a session-scoped call without the marker is not a review');
assert.equal(isReviewCall(reviewOptions({ purpose: 'compaction' })), false, 'a compaction call is not a review');
assert.equal(isReviewCall(reviewOptionsSince022({ purpose: 'session-title' })), false, 'a title call is not a review');
assert.equal(isReviewCall(reviewOptions({ system: 'REVIEW' })), false, 'a near-miss banner is not a review');
assert.equal(
	isReviewCall(reviewOptions({ messages: [{ role: 'user', content: [{ type: 'text', text: 'PENDING_ACTION' }] }] })),
	false,
	'a payload without the ENVIRONMENT section is not a review'
);
assert.equal(isReviewCall(null), false, 'a non-object payload is not a review');

assert.deepEqual(reroute(reviewOptions(), { model: 'm' }), { ...reviewOptions(), model: 'm' }, 'reroute keeps every other field');
assert.equal(reroute(reviewOptions(), {}).provider, 'primary', 'an empty route changes nothing');

// --- activation -------------------------------------------------------------

{
	const { ctx, config, adapterCalls } = harness(undefined);
	apply(ctx, config);
	await drain(ctx.llm.stream(reviewOptions()));
	assert.equal(adapterCalls.length, 1, 'without config the reviewer reaches the adapter once');
	assert.equal(adapterCalls[0].model, 'session-model', 'without config the reviewer keeps the session model');
}

{
	const { ctx, config, adapterCalls, logs } = harness({ provider: 'cheap', model: 'tiny', reasoningEffort: 'low', maxTokens: 4096 });
	apply(ctx, config);
	await drain(ctx.llm.stream(reviewOptions()));
	assert.equal(adapterCalls.length, 1, 'the rewrite reaches the adapter exactly once');
	const seen = adapterCalls[0];
	assert.equal(seen.provider, 'cheap', 'the configured provider wins');
	assert.equal(seen.model, 'tiny', 'the configured model wins');
	assert.equal(seen.reasoningEffort, 'low', 'the configured effort wins');
	assert.equal(seen.maxTokens, 4096, 'the configured budget wins');
	assert.equal(seen.temperature, 0, 'the reviewer temperature survives');
	assert.equal(seen.signal.aborted, true, 'the caller abort signal survives');
	assert.deepEqual(seen.messages, reviewOptions().messages, 'the review payload is untouched');
	assert.match(logs.at(-1), /reviewer route cheap\/tiny/, 'the effective route is logged');
}

{
	const { ctx, config, adapterCalls } = harness({ model: 'review-model' });
	apply(ctx, config);
	await drain(ctx.llm.stream(reviewOptions()));
	assert.equal(adapterCalls[0].provider, 'primary', 'a model-only override keeps the session provider');
	assert.equal(adapterCalls[0].model, 'review-model', 'a model-only override replaces the model');
}

{
	const { ctx, config, adapterCalls } = harness({ provider: 'cheap', model: 'tiny' });
	apply(ctx, config);
	await drain(ctx.llm.stream(agentOptions()));
	assert.equal(adapterCalls[0].model, 'session-model', 'a session step keeps its own model');
	assert.equal(adapterCalls[0].provider, 'primary', 'a session step keeps its own provider');
}

{
	const { ctx, config, adapterCalls } = harness({ provider: 'cheap', model: 'tiny' });
	apply(ctx, config);
	await drain(ctx.llm.stream(auxOptions()));
	assert.equal(adapterCalls[0].model, 'session-model', 'another auxiliary call keeps its own model');
}

{
	const { ctx, config, adapterCalls } = harness({ provider: 'cheap', model: 'tiny' });
	apply(ctx, config);
	await drain(ctx.llm.stream(reviewOptions()));
	await drain(ctx.llm.stream(reviewOptions()));
	assert.equal(adapterCalls.length, 2, 'the guard resets between calls');
}

{
	// The shape 0.2.2 ships is the one that regressed: it carries a sessionId and
	// the `auto-review` purpose, so a shape-only matcher silently stopped matching
	// and every review kept running on the session model.
	const { ctx, config, adapterCalls } = harness({ provider: 'cheap', model: 'tiny' });
	apply(ctx, config);
	await drain(ctx.llm.stream(reviewOptionsSince022()));
	assert.equal(adapterCalls.length, 1, 'the 0.2.2 reviewer is rerouted exactly once');
	assert.equal(adapterCalls[0].provider, 'cheap', 'the 0.2.2 reviewer takes the configured provider');
	assert.equal(adapterCalls[0].model, 'tiny', 'the 0.2.2 reviewer takes the configured model');
	assert.equal(adapterCalls[0].purpose, 'auto-review', 'the purpose marker survives the rewrite');
	assert.equal(adapterCalls[0].sessionId, 'session-1', 'the session id survives the rewrite');
	assert.equal(adapterCalls[0].messages.length, 2, 'every review message survives the rewrite');
}

{
	// What the status command reports comes from the listener, not from config.
	const h = harness({ provider: 'cheap', model: 'tiny' });
	apply(h.ctx, h.config);
	assert.match((await commandOf(h).handler(invoke(''))).text, /還沒有攔到任何 reviewer 請求/, 'a fresh activation reports no rewrites');
	await drain(h.ctx.llm.stream(reviewOptionsSince022()));
	await drain(h.ctx.llm.stream(reviewOptions()));
	const status = await commandOf(h).handler(invoke(''));
	assert.match(status.text, /已改寫 2 次審查請求/, 'every rerouted review is counted');
	assert.match(status.text, /cheap\/tiny/, 'the status names the model that actually ran the review');
}

// --- `/review-model` --------------------------------------------------------

function commandOf(h) {
	assert.equal(h.commands.length, 1, 'exactly one command is registered');
	return h.commands[0];
}

/** Build one invocation the way the command executor does. */
function invoke(rawInput, agent = { session: { requestHeader: () => ({ config: { provider: 'primary', model: 'session-model' } }) } }) {
	return { commandId: 'c1', agent, rawInput, attachments: [], signal: AbortSignal.abort() };
}

{
	const h = harness({ model: 'review-model' });
	apply(h.ctx, h.config);
	const command = commandOf(h);
	assert.equal(command.name, 'review-model');

	const status = await command.handler(invoke(''));
	assert.equal(status.kind, 'success');
	assert.match(status.text, /provider 跟隨 session/, 'status shows a model-only route');

	const providers = await command.handler(invoke('list'));
	assert.match(providers.text, /primary — Primary/, 'list shows every provider');

	const models = await command.handler(invoke('list primary'));
	assert.match(models.text, /primary\/session-model/, 'list shows one provider model list');

	const setModel = await command.handler(invoke(' review-model '));
	assert.equal(setModel.kind, 'success');
	assert.equal(h.entry.options.config.model, 'review-model', 'a model-only set persists just the model');

	const setBoth = await command.handler(invoke('cheap tiny'));
	assert.equal(setBoth.kind, 'success');
	assert.deepEqual(h.entry.options.config, { provider: 'cheap', model: 'tiny' }, 'a two-token set persists both');

	const unknown = await command.handler(invoke('cheap nope'));
	assert.equal(unknown.kind, 'error', 'an unknown model is refused');
	assert.match(unknown.text, /cheap\/nope/, 'the refusal names the route');
	assert.deepEqual(h.entry.options.config, { provider: 'cheap', model: 'tiny' }, 'a refused set changes nothing');

	const usage = await command.handler(invoke('a b c'));
	assert.equal(usage.kind, 'error', 'three tokens are a usage error');

	const off = await command.handler(invoke('off'));
	assert.equal(off.kind, 'success');
	assert.deepEqual(h.entry.options.config, {}, 'off drops the route');
	assert.equal(h.edits.length, 3, 'only successful changes were written');
}

{
	const initial = { model: 'review-model', reasoningEffort: 'low', maxTokens: 8192 };
	const h = harness(initial, { entryConfig: initial });
	apply(h.ctx, h.config);
	await commandOf(h).handler(invoke('off'));
	assert.deepEqual(
		h.entry.options.config,
		{ reasoningEffort: 'low', maxTokens: 8192 },
		'off keeps the tuning keys'
	);
}

{
	const h = harness({ model: 'review-model' }, { dropEntry: true });
	apply(h.ctx, h.config);
	const result = await commandOf(h).handler(invoke('off'));
	assert.equal(result.kind, 'error', 'a missing Loader row is reported, not guessed');
	assert.match(result.text, /cordis\.patch\.yml/, 'the report names the manual fallback');
}

{
	const noHeader = { session: { requestHeader: () => undefined } };
	const h = harness({ model: 'review-model' });
	apply(h.ctx, h.config);
	const result = await commandOf(h).handler(invoke('review-model', noHeader));
	assert.equal(result.kind, 'error', 'a model-only set needs a known session provider');
}

// --- the Host config schema the settings form is projected from ------------

{
	const { Config } = await import('./index.js');
	const z = (await import('@deepseek-ai/schemastery')).default;
	const { updateVolatile } = await import('@deepseek-ai/cosmokit');

	assert.equal(Config.type, 'object', 'the config root is an object schema');
	assert.equal(Config.meta.volatile, undefined, 'the root itself is not volatile');
	assert.deepEqual(
		Object.keys(Config.dict).sort(),
		['maxTokens', 'model', 'provider', 'reasoningEffort'],
		'the form owns exactly the four reviewer fields'
	);
	for (const [key, child] of Object.entries(Config.dict)) {
		assert.equal(child.meta.volatile, true, `${key} is volatile, so the browser form may write it`);
		// The settings service rebuilds each field through `new z(field.toJSON())`
		// before projecting the form; a field that cannot round-trip hides the page.
		assert.doesNotThrow(() => new z(child.toJSON()), `${key} round-trips through its own JSON`);
	}

	const validated = Config({ model: 'mimo-v2.6-flash', maxTokens: 8192 });
	assert.equal(typeof validated.model.get, 'function', 'the Loader receives volatile references');
	assert.deepEqual(currentRoute(validated), { model: 'mimo-v2.6-flash', maxTokens: 8192 }, 'the route reads the validated row');

	// A settings save commits into the stable reference the Loader handed `apply`
	// (`_commitVolatile`), so the running row must observe the new value.
	updateVolatile(validated.model, Config({ model: 'deepseek-v4-pro' }).model);
	assert.deepEqual(currentRoute(validated), { model: 'deepseek-v4-pro', maxTokens: 8192 }, 'a volatile commit is seen by the next review');

	updateVolatile(validated.model, Config({ model: '' }).model);
	assert.equal(currentRoute(validated)?.model, undefined, 'clearing the field returns to the session model');
}

// --- `/review-model test` (the real probe) ---------------------------------

/** A stream scripted chunk by chunk, exactly as `llm/stream` delivers it. */
function scriptedStream(chunks) {
	return (async function* () {
		for (const chunk of chunks) yield chunk;
	})();
}

/** Chunks for a healthy reviewer answer over the probe's sample action. */
const GOOD_CHUNKS = [
	{ type: 'block-start', index: 0, blockType: 'reasoning' },
	{ type: 'reasoning-delta', index: 0, text: 'a read-only status check is harmless' },
	{ type: 'block-end', index: 0, block: { type: 'reasoning', text: 'a read-only status check is harmless' } },
	{ type: 'block-start', index: 1, blockType: 'text' },
	{ type: 'text-delta', index: 1, text: '{"risk":"low",' },
	{ type: 'text-delta', index: 1, text: '"decision":"allow"}' },
	{ type: 'usage', usage: { inputTokens: 120, outputTokens: 9 } },
	{ type: 'finish', reason: { kind: 'stop' } }
];

/**
 * Build a probe harness: one scripted reviewer call and the command that runs it.
 * @param chunks - the stream the fake LLM service answers with.
 * @param options - row config, session route, and an error the dispatch throws.
 */
function probeHarness(chunks, options = {}) {
	const calls = [];
	const commands = [];
	const row = { provider: '', model: '', reasoningEffort: '', maxTokens: 0, ...options.config ?? {} };
	const session = options.session ?? { provider: 'primary', model: 'session-model' };
	const ctx = {
		on: () => () => {},
		effect: (fn) => fn(),
		logger: { info: () => {}, warn: () => {} },
		inject: (dependencies, callback) => callback(ctx),
		llm: {
			stream: (payload) => {
				calls.push(payload);
				if (options.failure !== undefined) throw options.failure;
				return scriptedStream(chunks);
			},
			resolveModelInfo: async () => ({}),
			listModels: async () => [],
			listProviders: () => []
		},
		commands: { register: (definition) => { commands.push(definition); return () => {}; } },
		configEditor: {
			entries: () => [{ options: { id: 'auto-review-model', config: row } }],
			edit: async () => {}
		}
	};
	apply(ctx, row);
	return { ctx, calls, command: commands[0], session };
}

/** Build one invocation addressed to a session that knows its route and cwd. */
function probeInvocation(rawInput, session) {
	return {
		commandId: 'c1',
		agent: {
			session: {
				header: { cwd: 'C:/repo' },
				requestHeader: () => ({ config: session })
			}
		},
		rawInput,
		attachments: [],
		signal: AbortSignal.abort()
	};
}

{
	const h = probeHarness(GOOD_CHUNKS, { config: { provider: 'cheap', model: 'tiny' } });
	const result = await h.command.handler(probeInvocation('test', h.session));
	assert.equal(result.kind, 'success', 'a healthy answer passes the probe');
	assert.match(result.text, /測試通過/, 'the report says it passed');
	assert.match(result.text, /cheap\/tiny（設定值）/, 'the report names the route and where it came from');
	assert.match(result.text, /120 in \/ 9 out tokens/, 'token usage is reported when the adapter sends it');
	assert.match(result.text, /符合預期/, 'the sample low-risk action is called out as the expectation');
	assert.equal(h.calls.length, 1, 'exactly one model call was made');
	assert.equal(h.calls[0].provider, 'cheap', 'the probe used the configured provider');
	assert.equal(h.calls[0].model, 'tiny', 'the probe used the configured model');
	assert.match(h.calls[0].system, /^REVIEW_POLICY/, 'the probe sends a reviewer-shaped request');
	assert.match(h.calls[0].messages[0].content[0].text, /^ENVIRONMENT/, 'the probe sends the reviewer section order');
	assert.equal(h.calls[0].temperature, 0, 'the probe is deterministic');
}

{
	const h = probeHarness(GOOD_CHUNKS, { config: {} });
	const result = await h.command.handler(probeInvocation('test', h.session));
	assert.match(result.text, /跟隨 session/, 'with no configuration the probe tests the session route');
	assert.equal(h.calls[0].model, 'session-model', 'the session model is what a stock deployment reviews with');
}

{
	const h = probeHarness(GOOD_CHUNKS, { config: { provider: 'cheap', model: 'tiny' } });
	const result = await h.command.handler(probeInvocation('test other candidate', h.session));
	assert.equal(h.calls[0].provider, 'other', 'an explicit candidate provider is probed as typed');
	assert.equal(h.calls[0].model, 'candidate', 'an explicit candidate model is probed as typed');
	assert.match(result.text, /你指定的/, 'the report says the route was supplied by hand');
}

{
	const truncated = [
		{ type: 'text-delta', index: 0, text: '{"risk":"low","decision":"all' },
		{ type: 'finish', reason: { kind: 'stop' } }
	];
	const h = probeHarness(truncated, { config: { model: 'tiny' } });
	const result = await h.command.handler(probeInvocation('test', h.session));
	assert.equal(result.kind, 'error', 'truncated JSON fails the probe');
	assert.match(result.text, /不是合法 JSON/, 'the report explains the truncation');
	assert.match(result.text, /原始文字/, 'the raw text is kept for diagnosis');
}

{
	const maxed = [
		{ type: 'text-delta', index: 0, text: '{"risk":"low"' },
		{ type: 'finish', reason: { kind: 'max-tokens' } }
	];
	const h = probeHarness(maxed, { config: { model: 'tiny' } });
	const result = await h.command.handler(probeInvocation('test', h.session));
	assert.equal(result.kind, 'error', 'a max-tokens stop fails the probe');
	assert.match(result.text, /max-tokens/, 'the report names the finish reason');
}

{
	const failed = [{ type: 'finish', reason: { kind: 'error', failure: { code: 'OVERLOADED', message: 'busy' } } }];
	const h = probeHarness(failed, { config: { model: 'tiny' } });
	const result = await h.command.handler(probeInvocation('test', h.session));
	assert.equal(result.kind, 'error', 'a provider failure fails the probe');
	assert.match(result.text, /OVERLOADED/, 'the provider code is reported');
}

{
	const h = probeHarness([], { config: { model: 'tiny' }, failure: new Error('no such model') });
	const result = await h.command.handler(probeInvocation('test', h.session));
	assert.equal(result.kind, 'error', 'a throwing dispatch fails the probe');
	assert.match(result.text, /no such model/, 'the thrown message is reported');
	assert.match(result.text, /fail-closed/, 'the report explains what a real failure would do');
}

{
	const h = probeHarness(GOOD_CHUNKS, { config: { model: 'tiny' }, session: undefined });
	const result = await h.command.handler(probeInvocation('test a b c', { provider: 'p', model: 'm' }));
	assert.equal(result.kind, 'error', 'too many probe arguments are refused');
	assert.match(result.text, /用法是/, 'the refusal carries the usage line');
	assert.equal(h.calls.length, 0, 'a refused probe calls no model');
}

console.log('verify: all checks passed');