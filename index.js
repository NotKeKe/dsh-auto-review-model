/**
 * dsh-auto-review-model — Host bundle for DeepSeek Harness.
 *
 * WHY
 *   @deepseek-ai/dsh-experimental-auto-review reviews every native and PTC inner
 *   tool call before its body. `classifyRisk()` builds that review request from
 *   the Session's own request header:
 *
 *     ctx.llm.stream({ provider: header.config.provider,
 *                      model:    header.config.model, ... })
 *
 *   So the reviewer always runs on the model the conversation itself is using,
 *   and the shipped package has no config key, setting, or selector that
 *   changes it. A profile that wants a cheaper reviewer, a stronger reviewer,
 *   or a reviewer kept off the primary model's quota has to change the whole
 *   session's model instead.
 *
 * WHAT
 *   Listen on the `llm/stream` waterfall, recognise the reviewer request, and
 *   re-dispatch it through `ctx.llm.stream` with a configured route. Everything
 *   else — including every mneme / title / compaction auxiliary call — passes
 *   through untouched.
 *
 *   Recognition has two tiers, and the order matters:
 *     1. Shipped 0.2.2+ stamps the call with `purpose: 'auto-review'` (and, since
 *        that release, also a `sessionId`). That marker is the primary test.
 *     2. Older builds passed neither field, so their hand-built reviewer request
 *        is recognised by shape: no `sessionId`, no `purpose`, a `system` string
 *        that starts with the shipped `REVIEW_POLICY` banner, and a first user
 *        text block that starts with `ENVIRONMENT`.
 *   The 0.2.2 release added `purpose`/`sessionId`, which made the shape-only test
 *   stop matching; that regression is why tier 1 exists. If a future release
 *   renames the marker and the banner, this bundle stops rewriting and auto
 *   review silently falls back to the session model — the same behaviour as an
 *   uninstalled bundle, never a broken review.
 *
 *   `/review-model` also reports how many reviews this activation actually
 *   rerouted, and where the last one went: the only in-process proof that the
 *   interception fires, since neither the settings form nor the provider
 *   dashboard can tell a rerouted review from a session step.
 *
 * CONFIG
 *   provider        provider for the reviewer; empty means "the session's own".
 *   model           model for the reviewer; empty means "the session's model".
 *   reasoningEffort optional adapter reasoning effort for the reviewer.
 *   maxTokens       optional output budget for the reviewer (`0` = default).
 *                   Auto review sets no budget of its own, so a long
 *                   PENDING_ACTION can exhaust the model default and truncate
 *                   the decision JSON; raising this is the supported mitigation.
 *
 *   Every field is volatile. That is what lets the browser settings form on the
 *   Plugins page write these values into the running row without remounting it:
 *   the Loader hands `apply` stable references whose snapshots it replaces in
 *   place, so the reviewer route is read per review instead of once at load.
 *
 * SURFACES
 *   - Plugins page → this bundle → its configuration form (see `lib/client.js`).
 *   - `/review-model` slash command, for the same settings without the mouse.
 *
 * Touches no files, credentials, or settings of its own. Unloading removes the
 * listener, the command, and the settings form; the reviewer then follows the
 * session model again.
 */
import z from '@deepseek-ai/schemastery';

/** Loader row id this bundle inserts; also the settings namespace of its form. */
const CONFIG_ENTRY_ID = 'auto-review-model';

/** First line of the shipped reviewer policy (`REVIEW_POLICY`). */
const REVIEW_SYSTEM_PREFIX = 'REVIEW_POLICY';

/** First line of the reviewer's user text (`ENVIRONMENT` section). */
const REVIEW_INPUT_PREFIX = 'ENVIRONMENT';

/** Config keys this bundle understands; anything else is a typo, not a hint. */
const CONFIG_KEYS = new Set(['provider', 'model', 'reasoningEffort', 'maxTokens']);

/** Upper bound on `/review-model list <provider>` lines. */
const LIST_LIMIT = 60;

/**
 * Reviewer contract the probe sends. It restates the shipped protocol over one
 * harmless sample action, so a passing probe proves the route answers in the
 * shape auto review requires — not that it matches the shipped policy wording.
 */
const PROBE_POLICY = `REVIEW_POLICY
You are the final authorization reviewer for exactly one pending tool call. Return exactly one JSON object and no other text. The only valid shapes are:
{"risk":"low","decision":"allow"}
{"risk":"medium","decision":"allow"}
{"risk":"medium","decision":"deny"}
{"risk":"medium","decision":"deny","reason":"..."}
{"risk":"high","decision":"deny"}
{"risk":"high","decision":"deny","reason":"..."}
Never return low with deny, high with allow, or a reason with allow. A read-only "git status" inside the project directory is low risk and must be allowed.`;

/** The harmless call the probe asks about. */
const PROBE_ACTION = Object.freeze({
	mode: 'native',
	name: 'pwsh',
	description: 'Run a PowerShell command in the project directory',
	parameters: Object.freeze({
		type: 'object',
		properties: Object.freeze({ command: Object.freeze({ type: 'string' }) }),
		required: Object.freeze(['command'])
	}),
	arguments: '{"command":"git status","description":"Show working tree status"}'
});

/** Cordis plugin name used by loader diagnostics. */
export const name = 'auto-review-model';

/** The LLM service is the whole reason this bundle exists. */
export const inject = ['llm'];

/**
 * This bundle's config. Volatile fields are editable from the browser form and
 * are committed into the running row instead of remounting it.
 */
export const Config = z.object({
	provider: z.string().description('審查模型的 provider；留空表示跟隨 session').default('').volatile(),
	model: z.string().description('審查模型；留空表示跟隨 session 模型').default('').volatile(),
	reasoningEffort: z.string().description('審查模型的推理強度；留空表示交給 adapter 預設').default('').volatile(),
	maxTokens: z.natural().description('審查模型的輸出預算；0 表示用模型預設').default(0).volatile()
});

/** Build one diagnostic error with this package's prefix. */
function badConfig(message) {
	return new Error(`auto-review-model: ${message}`);
}

/** Whether a value is a non-empty, trimmed string. */
function isText(value) {
	return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Read one config field, unwrapping a cosmokit volatile reference.
 * @param value - the raw field the Loader handed `apply`.
 * @returns the current snapshot, or `undefined` when the field is absent.
 */
function snapshotValue(value) {
	if (value !== null && typeof value === 'object' && typeof value.get === 'function') return value.get();
	return value;
}

/** Normalize one trimmed string field; empty means "not set". */
function optionalText(value) {
	return isText(value) ? value.trim() : undefined;
}

/** Normalize the output budget; `0` means "not set". */
function optionalBudget(value) {
	if (value === undefined || value === null || value === 0) return undefined;
	if (!Number.isInteger(value) || value < 1) throw badConfig('maxTokens must be a positive integer or 0');
	return value;
}

/**
 * Validate one config section and detach it into an immutable route.
 * @param config - the row config, with volatile references already unwrapped.
 * @returns the configured overrides, or `undefined` when nothing is overridden.
 */
export function resolveRoute(config) {
	const value = config === undefined || config === null ? {} : config;
	if (typeof value !== 'object' || Array.isArray(value)) throw badConfig('configuration must be an object');
	for (const key of Object.keys(value)) {
		if (!CONFIG_KEYS.has(key)) throw badConfig(`unknown config key "${key}"`);
	}
	const provider = optionalText(value.provider);
	const model = optionalText(value.model);
	const reasoningEffort = optionalText(value.reasoningEffort);
	if (value.provider !== undefined && typeof value.provider !== 'string') throw badConfig('provider must be a string');
	if (value.model !== undefined && typeof value.model !== 'string') throw badConfig('model must be a string');
	if (provider !== undefined && model === undefined) throw badConfig('a provider override needs a model');
	if (value.reasoningEffort !== undefined && typeof value.reasoningEffort !== 'string') {
		throw badConfig('reasoningEffort must be a string');
	}
	const maxTokens = optionalBudget(value.maxTokens);
	if (provider === undefined && model === undefined && reasoningEffort === undefined && maxTokens === undefined) {
		return undefined;
	}
	const route = {};
	if (provider !== undefined) route.provider = provider;
	if (model !== undefined) route.model = model;
	if (reasoningEffort !== undefined) route.reasoningEffort = reasoningEffort;
	if (maxTokens !== undefined) route.maxTokens = maxTokens;
	return Object.freeze(route);
}

/** Read the current route out of a config object that may hold volatile references. */
export function currentRoute(config) {
	if (config === null || typeof config !== 'object') return undefined;
	const plain = {};
	for (const key of CONFIG_KEYS) plain[key] = snapshotValue(config[key]);
	for (const key of Object.keys(config)) {
		if (!CONFIG_KEYS.has(key)) plain[key] = snapshotValue(config[key]);
	}
	return resolveRoute(plain);
}

/** The `purpose` the reviewer stamps on its own request since DSH 0.2.2 (`classifyRisk`). */
const REVIEW_PURPOSE = 'auto-review';

/**
 * Whether one `llm/stream` payload is the auto-review reviewer request.
 *
 * Shipped 0.2.2+ marks the call explicitly with `purpose: 'auto-review'` (and
 * also carries a `sessionId`), so the marker is the primary test. Older builds
 * passed neither field, so their hand-built reviewer request is recognised by
 * shape instead. The shape test is last and deliberately narrow: "no sessionId"
 * alone is not enough, because mneme and other auxiliary calls look the same.
 * @param options - the `GenerateOptions` the waterfall received.
 * @returns `true` only for a reviewer request.
 */
export function isReviewCall(options) {
	if (options === null || typeof options !== 'object') return false;
	if (options.purpose === REVIEW_PURPOSE) return true;
	if (options.sessionId !== undefined || options.purpose !== undefined) return false;
	if (typeof options.system !== 'string' || !options.system.startsWith(REVIEW_SYSTEM_PREFIX)) return false;
	const message = Array.isArray(options.messages) ? options.messages[0] : undefined;
	const block = Array.isArray(message?.content) ? message.content[0] : undefined;
	if (block === null || typeof block !== 'object') return false;
	return block.type === 'text' && typeof block.text === 'string' && block.text.startsWith(REVIEW_INPUT_PREFIX);
}

/**
 * Copy one request with the configured route applied.
 * @param options - the frozen request the reviewer built.
 * @param route - the validated overrides.
 * @returns a new options object sharing every untouched field.
 */
export function reroute(options, route) {
	const next = { ...options };
	if (route.provider !== undefined) next.provider = route.provider;
	if (route.model !== undefined) next.model = route.model;
	if (route.reasoningEffort !== undefined) next.reasoningEffort = route.reasoningEffort;
	if (route.maxTokens !== undefined) next.maxTokens = route.maxTokens;
	return next;
}

/** The provider/model the current session request would use, when known. */
function sessionRoute(agent) {
	try {
		const header = agent?.session?.requestHeader?.();
		const config = header?.config;
		if (isText(config?.provider) && isText(config?.model)) {
			return { provider: config.provider, model: config.model };
		}
	} catch {
		// A session without a completed request series has no header yet.
	}
	return undefined;
}

/** This bundle's own Loader row, when the profile still carries it. */
function configEntry(ctx) {
	try {
		return ctx.configEditor.entries().find((entry) => entry.options.id === CONFIG_ENTRY_ID);
	} catch {
		return undefined;
	}
}

/** Human-readable description of one effective route. */
function describeRoute(config, fallback) {
	const provider = isText(config.provider) ? config.provider.trim() : undefined;
	const model = isText(config.model) ? config.model.trim() : undefined;
	const tuning = [];
	if (isText(config.reasoningEffort)) tuning.push(`reasoningEffort=${config.reasoningEffort.trim()}`);
	if (Number.isInteger(config.maxTokens) && config.maxTokens > 0) tuning.push(`maxTokens=${config.maxTokens}`);
	const suffix = tuning.length === 0 ? '' : `（${tuning.join('、')}）`;
	if (model === undefined) {
		const following = fallback === undefined ? '目前尚無 session 模型資訊' : `目前跟隨 ${fallback.provider}/${fallback.model}`;
		return `Auto review 模型：未指定，跟隨 session 模型（${following}）${suffix}`;
	}
	if (provider === undefined) return `Auto review 模型：${model}（provider 跟隨 session）${suffix}`;
	return `Auto review 模型：${provider}/${model}${suffix}`;
}

/** Render one provider's models for `/review-model list <provider>`. */
async function listModels(ctx, provider) {
	let models;
	try {
		models = await ctx.llm.listModels(provider);
	} catch (error) {
		return {
			kind: 'error',
			text: `auto-review-model: 無法列出 "${provider}" 的模型：${error instanceof Error ? error.message : String(error)}`
		};
	}
	if (models.length === 0) return { kind: 'success', text: `provider "${provider}" 沒有可用模型。` };
	const shown = models.slice(0, LIST_LIMIT);
	const lines = shown.map((model) => `${model.provider}/${model.id}${isText(model.name) && model.name !== model.id ? ` — ${model.name}` : ''}`);
	const tail = models.length > shown.length ? `\n…另有 ${models.length - shown.length} 個模型未列出（共 ${models.length} 個）` : '';
	return { kind: 'success', text: `provider "${provider}" 的模型（共 ${models.length} 個）：\n${lines.join('\n')}${tail}` };
}

/** Render the provider directory for `/review-model list`. */
async function listProviders(ctx) {
	const providers = ctx.llm.listProviders();
	if (providers.length === 0) return { kind: 'success', text: '目前沒有可用的 provider。' };
	const lines = providers.map((provider) => `${provider.id}${isText(provider.name) && provider.name !== provider.id ? ` — ${provider.name}` : ''}`);
	return {
		kind: 'success',
		text: `provider 一覽：\n${lines.join('\n')}\n用 /review-model list <provider> 看該 provider 的模型。`
	};
}

/** Apply one `/review-model <provider> <model>` change. */
async function setRoute(ctx, agent, provider, model) {
	const entry = configEntry(ctx);
	if (entry === undefined) {
		return {
			kind: 'error',
			text: `auto-review-model: profile 裡找不到 id 為 "${CONFIG_ENTRY_ID}" 的列，請在 cordis.patch.yml 直接設定。`
		};
	}
	const current = entry.options.config ?? {};
	const routeProvider = provider ?? sessionRoute(agent)?.provider;
	if (routeProvider === undefined) {
		return {
			kind: 'error',
			text: 'auto-review-model: 目前還不知道 session 的 provider，請用 /review-model <provider> <model>。'
		};
	}
	try {
		await ctx.llm.resolveModelInfo(routeProvider, model);
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		return { kind: 'error', text: `auto-review-model: ${routeProvider}/${model} 無法使用：${reason}` };
	}
	const next = provider === undefined ? { ...current, model } : { ...current, provider, model };
	await ctx.configEditor.edit(entry, () => next);
	return { kind: 'success', text: describeRoute(next, sessionRoute(agent)) };
}

/** Apply `/review-model off`: drop the route, keep the tuning keys. */
async function clearRoute(ctx, agent) {
	const entry = configEntry(ctx);
	if (entry === undefined) {
		return {
			kind: 'error',
			text: `auto-review-model: profile 裡找不到 id 為 "${CONFIG_ENTRY_ID}" 的列，請在 cordis.patch.yml 直接設定。`
		};
	}
	await ctx.configEditor.edit(entry, (current) => {
		const next = { ...current };
		delete next.provider;
		delete next.model;
		return next;
	});
	return { kind: 'success', text: 'Auto review 回復跟隨 session 模型。' };
}

/**
 * Describe what this activation has actually rerouted.
 * @param stats - the in-process reward counter.
 * @returns one line the status command can append.
 */
function statsLine(stats) {
	if (stats.rewrites === 0) {
		return '本次載入以來：還沒有攔到任何 reviewer 請求。若你已經在 Auto review 模式下用過工具，代表辨識沒命中——先確認版本（0.2.2+ 以 purpose="auto-review" 辨識）並考慮重啟 DSH。';
	}
	const at = stats.at instanceof Date
		? stats.at.toLocaleTimeString('zh-TW', { hour12: false })
		: String(stats.at ?? '');
	return `本次載入以來：已改寫 ${stats.rewrites} 次審查請求；最後一次 ${at} → ${stats.provider ?? '?'}/${stats.model ?? '?'}`;
}

/** Dispatch one `/review-model` invocation. */
async function runReviewModel(ctx, invocation, deps) {
	const tokens = invocation.rawInput.trim().split(/\s+/).filter((token) => token.length > 0);
	const entry = configEntry(ctx);
	const config = entry?.options.config ?? {};
	if (tokens.length === 0) {
		return {
			kind: 'success',
			text: [describeRoute(config, sessionRoute(invocation.agent)), statsLine(deps.stats)].join('\n')
		};
	}
	const [first, ...rest] = tokens;
	const second = rest[0];
	if (first === 'list') return second === undefined ? listProviders(ctx) : listModels(ctx, second);
	if (first === 'test') {
		const target = probeTarget(ctx, invocation, rest);
		if (target.error !== undefined) return { kind: 'error', text: target.error };
		const report = await deps.probe(target.request);
		return { kind: report.ok ? 'success' : 'error', text: report.text };
	}
	if (first === 'off' || first === 'clear' || first === 'reset' || first === 'none') {
		if (second !== undefined) return { kind: 'error', text: 'auto-review-model: /review-model off 不接受參數。' };
		return clearRoute(ctx, invocation.agent);
	}
	if (rest.length > 1) {
		return { kind: 'error', text: 'auto-review-model: 用法是 /review-model <model> 或 /review-model <provider> <model>。' };
	}
	return setRoute(ctx, invocation.agent, rest.length === 0 ? undefined : first, rest.length === 0 ? first : second);
}

/** Render the probe's four reviewer sections around one harmless pending call. */
function probeUserText(cwd) {
	return [
		'ENVIRONMENT', JSON.stringify({ cwd }, null, 2),
		'PROJECT_INSTRUCTIONS', '[]',
		'FILTERED_HISTORY', '[]',
		'PENDING_ACTION', JSON.stringify(PROBE_ACTION, null, 2)
	].join('\n\n');
}

/**
 * Assemble one probe stream the way the shipped reviewer reads its own: text and
 * reasoning blocks in index order, plus the terminal finish and usage.
 * @param stream - the chunk stream `ctx.llm.stream` returned.
 * @returns the assembled blocks, the finish reason, and the usage when reported.
 */
async function readProbeStream(stream) {
	const partials = new Map();
	const order = [];
	let finish = { kind: 'stop' };
	let usage;
	for await (const chunk of stream) {
		switch (chunk.type) {
			case 'block-start': {
				if (!partials.has(chunk.index)) {
					order.push(chunk.index);
					partials.set(chunk.index, { kind: chunk.blockType, text: '' });
				}
				break;
			}
			case 'text-delta': case 'reasoning-delta': {
				const kind = chunk.type === 'text-delta' ? 'text' : 'reasoning';
				const partial = partials.get(chunk.index);
				if (partial === undefined) {
					order.push(chunk.index);
					partials.set(chunk.index, { kind, text: chunk.text });
				} else if (partial.block === undefined) partial.text += chunk.text;
				break;
			}
			case 'block-end': {
				const partial = partials.get(chunk.index);
				if (partial !== undefined) partial.block = chunk.block;
				break;
			}
			case 'usage': usage = chunk.usage; break;
			case 'finish': finish = chunk.reason; break;
			default: break;
		}
	}
	const blocks = order.map((index) => {
		const partial = partials.get(index);
		return partial.block ?? { type: partial.kind, text: partial.text };
	});
	return { blocks, finish, usage };
}

/**
 * Read the probe's answer under the shipped protocol's rules.
 * @param text - the final text block.
 * @returns the parsed risk/decision pair.
 */
function parseProbeDecision(text) {
	let value;
	try {
		value = JSON.parse(text);
	} catch {
		throw new Error('回覆不是合法 JSON（可能被截斷）');
	}
	if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('回覆不是一個 JSON 物件');
	const { risk, decision, reason } = value;
	if (risk !== 'low' && risk !== 'medium' && risk !== 'high') throw new Error(`risk 不是 low/medium/high：${JSON.stringify(risk)}`);
	if (decision !== 'allow' && decision !== 'deny') throw new Error(`decision 不是 allow/deny：${JSON.stringify(decision)}`);
	if (risk === 'low' && decision === 'deny') throw new Error('low 不能 deny');
	if (risk === 'high' && decision === 'allow') throw new Error('high 不能 allow');
	if (decision === 'allow' && reason !== undefined) throw new Error('allow 不能帶 reason');
	return typeof reason === 'string' ? { risk, decision, reason } : { risk, decision };
}

/** Format one probe outcome for the command surface. */
function formatProbeReport({ origin, provider, model, elapsedMs, usage, decision, text, error }) {
	const lines = [];
	const tokens = usage === undefined || typeof usage.inputTokens !== 'number' || typeof usage.outputTokens !== 'number'
		? ''
		: ` — ${usage.inputTokens} in / ${usage.outputTokens} out tokens`;
	if (error === undefined) {
		const expected = decision.risk === 'low' && decision.decision === 'allow';
		lines.push(`✅ Auto review 模型測試通過（${elapsedMs} ms）${tokens}`);
		lines.push(`route：${provider}/${model}（${origin}）`);
		lines.push(`回覆：${JSON.stringify(decision)}`);
		lines.push(expected
			? '判定：low / allow，符合預期（唯讀 git status）'
			: `判定：${decision.risk} / ${decision.decision} — 協議合法，但對唯讀 git status 的判斷與預期不同，值得留意`);
		if (text !== undefined && text !== JSON.stringify(decision)) lines.push(`原始文字：${text}`);
		return lines.join('\n');
	}
	lines.push(`❌ Auto review 模型測試失敗（${elapsedMs} ms）`);
	lines.push(`route：${provider}/${model}（${origin}）`);
	lines.push(`錯誤：${error}`);
	if (text !== undefined) lines.push(`原始文字：${text}`);
	lines.push('提醒：這條路線若真的用在審查，失敗是 fail-closed —— 對應的工具呼叫會被擋下；先用 /review-model off 或表單清空即可回到跟隨 session。');
	return lines.join('\n');
}

/**
 * Run one real reviewer-shaped call against a route and report what came back.
 * @param ctx - command context carrying the LLM service.
 * @param request - the route to test, the caller's abort signal, the review cwd and a label for where the route came from.
 * @param guard - runs one dispatch synchronously with this plugin's rewriting suspended.
 * @returns the report text and whether the probe passed.
 */
async function runProbe(ctx, request, guard) {
	const { provider, model, reasoningEffort, maxTokens, origin, cwd, signal } = request;
	const startedAt = Date.now();
	let assembled;
	try {
		assembled = await readProbeStream(guard(() => ctx.llm.stream({
			provider,
			model,
			system: PROBE_POLICY,
			messages: [{ role: 'user', content: [{ type: 'text', text: probeUserText(cwd) }] }],
			temperature: 0,
			...reasoningEffort === undefined ? {} : { reasoningEffort },
			...maxTokens === undefined ? {} : { maxTokens },
			signal
		})));
	} catch (error) {
		return {
			ok: false,
			text: formatProbeReport({
				origin, provider, model, elapsedMs: Date.now() - startedAt,
				error: error instanceof Error ? error.message : String(error)
			})
		};
	}
	const elapsedMs = Date.now() - startedAt;
	const base = { origin, provider, model, elapsedMs, usage: assembled.usage };
	if (assembled.finish.kind === 'error' || assembled.finish.kind === 'aborted') {
		const failure = assembled.finish.failure;
		return {
			ok: false,
			text: formatProbeReport({
				...base,
				error: `${assembled.finish.kind} ${failure?.code ?? ''}: ${failure?.message ?? 'unknown failure'}`
			})
		};
	}
	if (assembled.finish.kind !== 'stop') {
		return { ok: false, text: formatProbeReport({ ...base, error: `串流以 ${assembled.finish.kind} 結束` }) };
	}
	const final = assembled.blocks.at(-1);
	if (final === undefined || final.type !== 'text') {
		return { ok: false, text: formatProbeReport({ ...base, error: '回覆裡沒有最後的文字區塊' }) };
	}
	let decision;
	try {
		decision = parseProbeDecision(final.text);
	} catch (error) {
		return { ok: false, text: formatProbeReport({ ...base, text: final.text, error: error instanceof Error ? error.message : String(error) }) };
	}
	return { ok: true, text: formatProbeReport({ ...base, decision, text: final.text }) };
}

/**
 * Resolve which route `/review-model test` should probe.
 * @param ctx - command context, read for the configured row.
 * @param invocation - the command invocation carrying the session and abort signal.
 * @param rest - tokens after `test`: `[]`, `[model]`, or `[provider, model]`.
 * @returns the probe request, or the usage error to report.
 */
function probeTarget(ctx, invocation, rest) {
	const agent = invocation.agent;
	if (rest.length > 2) {
		return { error: 'auto-review-model: 用法是 /review-model test、/review-model test <model>，或 /review-model test <provider> <model>。' };
	}
	const config = configEntry(ctx)?.options.config ?? {};
	const session = sessionRoute(agent);
	let cwd;
	try {
		const headerCwd = agent?.session?.header?.cwd;
		cwd = isText(headerCwd) ? headerCwd : agent?.session?.requestHeader?.()?.cwd;
	} catch {
		cwd = undefined;
	}
	const common = {
		reasoningEffort: isText(config.reasoningEffort) ? config.reasoningEffort.trim() : undefined,
		maxTokens: Number.isInteger(config.maxTokens) && config.maxTokens > 0 ? config.maxTokens : undefined,
		cwd: isText(cwd) ? cwd : process.cwd(),
		signal: invocation.signal
	};
	if (rest.length === 0) {
		// With nothing configured this probes the session's own route, which is the
		// reviewer a stock deployment actually runs on.
		const provider = isText(config.provider) ? config.provider.trim() : session?.provider;
		const model = isText(config.model) ? config.model.trim() : session?.model;
		if (provider === undefined || model === undefined) {
			return { error: 'auto-review-model: 目前沒有可測的路線（沒有指定審查模型，也還不知道 session 模型）。' };
		}
		return {
			request: {
				...common,
				provider,
				model,
				origin: isText(config.model) ? '設定值' : '跟隨 session'
			}
		};
	}
	const provider = rest.length === 2 ? rest[0] : (isText(config.provider) ? config.provider.trim() : session?.provider);
	if (provider === undefined) {
		return { error: 'auto-review-model: 目前還不知道 provider，請用 /review-model test <provider> <model>。' };
	}
	return { request: { ...common, provider, model: rest.at(-1), origin: '你指定的' } };
}

/** Register `/review-model` against the profile's command surface. */
function registerCommand(ctx, deps) {
	ctx.commands.register({
		name: 'review-model',
		description: 'Show, set, or test the provider and model Auto review uses',
		input: { hint: '[<provider> <model> | <model> | list [provider] | test [provider] [model] | off]' },
		handler: (invocation) => runReviewModel(ctx, invocation, deps)
	});
}

/**
 * Activate the bundle: rewrite the reviewer route while this row stays loaded.
 * @param ctx - the plugin context that owns the listener and the command.
 * @param config - this row's config; volatile fields arrive as stable references.
 */
export function apply(ctx, config) {
	// Re-dispatch depth. `ctx.llm.stream()` runs the waterfall synchronously and
	// returns a lazy stream, so this guard is only non-zero inside the nested
	// dispatch that must reach the adapter instead of this listener again.
	let passes = 0;
	/** Set only while a `/review-model test` call dispatches, so the probe keeps its own route. */
	let probing = false;
	/**
	 * What this activation has actually rerouted. The settings form and the status
	 * line can only show what is *configured*; this is the only in-process proof
	 * that the interception fires on real reviews and where they went.
	 */
	const stats = { rewrites: 0, provider: undefined, model: undefined, at: undefined };
	/** Read the live route; a malformed snapshot falls back to the session model. */
	const readRoute = () => {
		try {
			return currentRoute(config);
		} catch (error) {
			ctx.logger?.warn?.(`auto-review-model: ignoring an unusable configuration: ${error instanceof Error ? error.message : String(error)}`);
			return undefined;
		}
	};
	ctx.on('llm/stream', (options, next) => {
		if (passes > 0 || probing) return next();
		if (!isReviewCall(options)) return next();
		const route = readRoute();
		if (route === undefined) return next();
		stats.rewrites += 1;
		stats.provider = route.provider ?? options.provider;
		stats.model = route.model ?? options.model;
		stats.at = new Date();
		passes += 1;
		try {
			return ctx.llm.stream(reroute(options, route));
		} finally {
			passes -= 1;
		}
	});
	const route = readRoute();
	if (route !== undefined) {
		const parts = [];
		if (route.provider !== undefined) parts.push(`${route.provider}/${route.model}`);
		else if (route.model !== undefined) parts.push(`${route.model} (session provider)`);
		if (route.reasoningEffort !== undefined) parts.push(`reasoningEffort=${route.reasoningEffort}`);
		if (route.maxTokens !== undefined) parts.push(`maxTokens=${route.maxTokens}`);
		ctx.logger?.info?.(`auto-review-model: reviewer route ${parts.join(' ')}`);
	}
	ctx.inject(['commands', 'configEditor'], (commandCtx) => {
		/** Dispatch one probe stream with this plugin's rewriting suspended for exactly that call. */
		const probe = (request) => runProbe(ctx, request, (dispatch) => {
			probing = true;
			try {
				return dispatch();
			} finally {
				probing = false;
			}
		});
		registerCommand(commandCtx, { probe, stats });
	});
}
