/**
 * Offline checks for the browser half. Run: node verify-client.mjs
 *
 * The page cannot be compiled here (no tsdown), so this exercises the bundle
 * exactly the way the module loader does: register the factory, call it with a
 * `require` table, then drive the plugin against a stub client context. It
 * catches syntax errors, a wrong registration shape, and a form that would
 * throw on first render — the failures that would otherwise only show up in the
 * browser.
 */
import assert from 'node:assert/strict';

/** Capture the one `load()` the bundle performs instead of executing it. */
let registration;
const jsxRuntime = {
	Fragment: 'Fragment',
	jsx: (type, props, key) => ({ type, props, key }),
	jsxs: (type, props, key) => ({ type, props, key })
};

globalThis.window = {
	__ModuleLoader__: {
		load(options) {
			registration = options;
		}
	}
};

await import('./lib/client.js');
assert.ok(registration, 'the bundle registers a factory with the module loader');
assert.equal(registration.id, '@local/dsh-auto-review-model', 'the bundle id is the package name');
assert.equal(typeof registration.factory, 'function', 'the factory is a function');

// --- stub platform modules ------------------------------------------------

/** Field specs: mirror the primitives' text/number conversion contract. */
function textSpec(field) {
	return {
		field,
		format: (value) => (typeof value === 'string' ? value : ''),
		parse: (text) => (text.trim() === '' ? { kind: 'clear' } : { kind: 'set', value: text.trim() })
	};
}

function numberSpec(field) {
	return {
		field,
		format: (value) => (typeof value === 'number' ? String(value) : ''),
		parse: (text) => {
			const trimmed = text.trim();
			if (trimmed === '') return { kind: 'clear' };
			const parsed = Number(trimmed);
			return Number.isFinite(parsed) ? { kind: 'set', value: parsed } : undefined;
		}
	};
}

/** A staged form that keeps the shape the page depends on. */
class SettingsFormModel {
	constructor(scope, specs) {
		this.scope = scope;
		this.specs = new Map(specs.map((spec) => [spec.field, spec]));
		this.staged = new Map();
	}
	bind(project) {
		this.project = project;
		return { getSnapshot: () => project(), subscribe: () => () => {} };
	}
	shell() {
		const snapshot = this.scope.getSnapshot();
		return {
			available: snapshot.status === 'ready',
			writable: snapshot.writable,
			dirty: this.staged.size > 0,
			invalid: false,
			saving: false,
			failed: false
		};
	}
	field(field) {
		const staged = this.staged.get(field);
		if (staged !== undefined) return { text: staged, overridden: true, invalid: false };
		const value = this.scope.getSnapshot().value[field];
		return { text: this.specs.get(field).format(value), overridden: Boolean(this.scope.getSnapshot().user[field]), invalid: false };
	}
	actions() {
		return {
			edit: (field, text) => this.staged.set(field, text),
			resetField: (field) => this.staged.set(field, ''),
			save: () => {},
			discard: () => this.staged.clear()
		};
	}
	dispose() {}
}

const primitives = {
	SettingsFormModel,
	SettingsForm: 'SettingsForm',
	SettingsValueField: 'SettingsValueField',
	Pill: 'Pill',
	Button: 'Button',
	settingsTextField: textSpec,
	settingsNumberField: numberSpec
};

const react = {
	useState: (initial) => {
		const slot = { value: typeof initial === 'function' ? initial() : initial };
		stateSlots.push(slot);
		return [slot.value, (next) => {
			slot.value = typeof next === 'function' ? next(slot.value) : next;
		}];
	},
	useEffect: () => {},
	useRef: (value) => ({ current: value })
};

/** Every `useState` slot the rendered components create, in call order. */
const stateSlots = [];

const exportsOfBundle = registration.factory((id) => {
	if (id === 'react/jsx-runtime') return jsxRuntime;
	if (id === 'react') return react;
	if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitives;
	throw new Error(`unexpected require("${id}")`);
});

assert.deepEqual(
	exportsOfBundle.inject,
	['slots', 'locale', 'configForms', 'remote', 'remote.session'],
	'the plugin injects the services its page needs, including the remote root segment'
);
assert.equal(typeof exportsOfBundle.apply, 'function', 'the plugin exports apply');

// --- drive apply() against a stub client context ---------------------------

const dictionaries = [];
const registered = [];
const scopes = [];
const servedWatches = [];
const effects = [];

const scopeState = {
	status: 'ready',
	writable: true,
	value: { provider: 'opencode-go', model: 'deepseek-v4-pro', reasoningEffort: '', maxTokens: 0 },
	user: { model: 'deepseek-v4-pro' },
	revision: 3
};

const ctx = {
	locale: {
		bind: (ns) => (key) => `${ns}.${key}`,
		register: (ns, dictionariesOf) => {
			dictionaries.push([ns, dictionariesOf]);
			return () => {};
		}
	},
	configForms: {
		get: (ns) => {
			const scope = {
				getSnapshot: () => scopeState,
				subscribe: () => () => {},
				set: async () => true,
				mutate: async () => true
			};
			scopes.push([ns, scope]);
			return scope;
		},
		whileServed: (namespaces, register) => {
			servedWatches.push(namespaces);
			return register(new Set(namespaces));
		}
	},
	slots: {
		inject: (slotName, register) => {
			assert.equal(slotName, 'plugins.bundle.config', 'the page lives on the bundle page');
			return register();
		},
		register: (options, component) => {
			registered.push({ options, component });
			return () => {};
		}
	},
	remote: {
		session: {
			modelCatalog: async () => ({
				ok: true,
				value: {
					groups: [
						{ id: 'opencode-go', name: 'OpenCode Go', models: [{ id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' }, { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }] },
						{ id: 'cheap', models: [{ id: 'tiny' }] }
					]
				}
			})
		}
	},
	effect: (fn, label) => {
		effects.push(label);
		return fn();
	}
};

exportsOfBundle.apply(ctx);

assert.equal(dictionaries.length, 1, 'the page registers its dictionaries');
assert.equal(dictionaries[0][0], 'autoReviewModel', 'the dictionary namespace is namespaced by plugin');
assert.ok(dictionaries[0][1].zh && dictionaries[0][1].en, 'both locales are provided');

assert.deepEqual(scopes.map(([ns]) => ns), ['auto-review-model'], 'the form targets the Host row id');
assert.deepEqual(servedWatches, [['auto-review-model']], 'the page waits for the served namespace');
assert.equal(registered.length, 1, 'exactly one page is registered');

const [page] = registered;
assert.equal(page.options.name, 'plugins.bundle.config');
assert.equal(page.options.key, '@local/dsh-auto-review-model', 'the key is the bundle package name');
assert.equal(page.options.locale, 'autoReviewModel');

const injected = page.options.inject();
assert.equal(typeof injected.loadCatalog, 'function', 'the page receives the catalog reader');
for (const action of ['edit', 'resetField', 'save', 'discard']) {
	assert.equal(typeof injected[action], 'function', `the page receives ${action}`);
}
assert.ok(injected.hooks.autoReviewModelCard, 'the page receives its snapshot hook');

const groups = await injected.loadCatalog();
assert.deepEqual(
	groups.map((group) => [group.id, group.name, group.models.length]),
	[['opencode-go', 'OpenCode Go', 2], ['cheap', 'cheap', 1]],
	'the catalog is projected with fallback names'
);

// --- DSH 0.2.3+ moved the catalog to remote.models.catalog() ---------------
// The old Host answered remote.session.modelCatalog(). Since 0.2.3-alpha.3 the
// catalog is a deployment-level models namespace served as the Cordis child
// Service remote.models; the session method is gone (0.3.0-rc.3 confirms).
// The new service must be read with ctx.get(): putting it in `inject` would
// park this whole plugin on old DSH builds where it does not exist.
{
	const originalGet = ctx.get;
	const originalSession = ctx.remote.session;
	const calls = [];
	const newModel = { id: 'new-model', name: 'New Model' };
	ctx.get = (name) => (name === 'remote.models'
		? { catalog: async () => { calls.push('new'); return { ok: true, value: { groups: [{ id: 'new-provider', models: [newModel] }] } }; } }
		: undefined);
	// Simulate 0.3.0-rc.3: the session namespace exists, the method does not.
	ctx.remote.session = {};
	const newGroups = await injected.loadCatalog();
	assert.deepEqual(newGroups, [{ id: 'new-provider', name: 'new-provider', models: [{ id: 'new-model', name: 'New Model' }] }],
		'the 0.2.3+ remote.models.catalog() catalog is projected');
	assert.deepEqual(calls, ['new'], 'the new namespace is used when the session method is gone');

	// If both exist, the current namespace wins.
	ctx.remote.session = { modelCatalog: async () => { throw new Error('old catalog must not be called when models.catalog exists'); } };
	assert.deepEqual(await injected.loadCatalog(), newGroups, 'models.catalog is preferred when both generations are present');

	// No catalog at all: explain both endpoints instead of a TypeError.
	ctx.remote.session = {};
	ctx.get = () => undefined;
	await assert.rejects(injected.loadCatalog(), /neither remote\.models\.catalog\(\) nor remote\.session\.modelCatalog\(\)/,
		'a deployment exposing neither catalog endpoint reports both names');

	// A client whose ctx has no get() at all (older Cordis) still falls back.
	ctx.get = undefined;
	ctx.remote.session = originalSession;
	assert.deepEqual(await injected.loadCatalog(), groups, 'the old ctx.remote.session.modelCatalog() path still works');
	ctx.get = originalGet;
	ctx.remote.session = originalSession;
}

// --- render the page the way the slot does --------------------------------

const state = injected.hooks.autoReviewModelCard.getSnapshot();
assert.equal(state.provider.text, 'opencode-go', 'the staged provider comes from the Host value');
assert.equal(state.model.text, 'deepseek-v4-pro');
assert.equal(state.maxTokens.text, '0');

/** Build the props the slot hands the component. */
const props = {
	...injected,
	t: (key) => key,
	view: 'page',
	useAutoReviewModelCard: (select) => select(state)
};

const summary = page.component({ ...props, view: 'summary' });
assert.equal(summary, 'description', 'the summary view is the one-line description');

const tree = page.component(props);
assert.equal(tree.type, 'SettingsForm', 'the page renders the shared settings form');
assert.equal(tree.props.onSave, injected.save, 'the form saves through the injected action');
assert.equal(tree.props.onDiscard, injected.discard);
assert.equal(tree.props.labels.save, 'save', 'the form is given localized labels');

const names = tree.props.children.map((child) => (child.type === 'SettingsValueField' ? child.props.id : typeof child.type === 'function' ? child.type.name : child.type));
assert.deepEqual(
	names,
	['auto-review-model-provider', 'auto-review-model-model', 'ModelChoices', 'auto-review-model-reasoningEffort', 'auto-review-model-maxTokens', 'TestSection'],
	'both fields, the browser, both advanced fields, and the test block render in order'
);
assert.equal(tree.props.children[4].props.numeric, true, 'the budget field is numeric');

// --- the test block -------------------------------------------------------

/** Render the block through the tree's own element and return its element. */
function renderTestBlock(override) {
	const element = tree.props.children[5];
	return element.type({ ...element.props, ...override });
}

/** Render the block, click its check button, and return the verdict it produced. */
function checkWith(override) {
	const block = renderTestBlock(override);
	const reportSlot = stateSlots.at(-2);
	clickButton(block, 'checkSetting');
	return reportSlot.value;
}

/** Click one button of the rendered block by its label. */
function clickButton(blockTree, label) {
	const buttons = [];
	(function walk(node) {
		if (node === null || typeof node !== 'object') return;
		if (node.type === 'Button') buttons.push(node);
		for (const child of flat(node.props?.children)) walk(child);
	})(blockTree);
	const button = buttons.find((candidate) => candidate.props.children === label);
	assert.ok(button, `the test block offers a "${label}" button`);
	button.props.onClick();
}

{
	// The catalog check reads the staged fields: a known route passes.
	const verdict = checkWith({ groups });
	assert.match(verdict, /checkOk/, 'a route that exists in the catalog passes the check');
	assert.match(verdict, /opencode-go\/deepseek-v4-pro/, 'the verdict names the checked route');
}

{
	const badState = {
		...injected.hooks.autoReviewModelCard.getSnapshot(),
		model: { text: 'no-such-model', overridden: true, invalid: false }
	};
	assert.match(checkWith({ groups, state: badState }), /checkUnknownModel/, 'a model missing from the provider is reported');
}

{
	const badProvider = {
		...injected.hooks.autoReviewModelCard.getSnapshot(),
		provider: { text: 'nope', overridden: true, invalid: false },
		model: { text: 'deepseek-v4-pro', overridden: true, invalid: false }
	};
	assert.match(checkWith({ groups, state: badProvider }), /checkUnknownProvider/, 'a provider missing from the catalog is reported');
}

{
	const followed = {
		...injected.hooks.autoReviewModelCard.getSnapshot(),
		provider: { text: '', overridden: false, invalid: false },
		model: { text: '', overridden: false, invalid: false }
	};
	assert.match(checkWith({ groups, state: followed }), /checkFollowed/, 'an empty route is reported as following the session');
}

{
	const missingCatalog = { ...injected.hooks.autoReviewModelCard.getSnapshot(), model: { text: 'x', overridden: true, invalid: false } };
	assert.match(checkWith({ groups: [], state: missingCatalog }), /checkNoCatalog/, 'an unloaded catalog is reported instead of guessing');
}

const browser = tree.props.children[2];
// The page loads the catalog from an effect; render the browser with the loaded
// catalog so its choices are the ones a real first paint shows after loading.
const browserTree = browser.type({ ...browser.props, catalog: { status: 'ready', groups, error: null } });
const pills = [];
(function collect(node) {
	if (node === null || typeof node !== 'object') return;
	if (node.type === 'Pill') pills.push(node);
	for (const child of flat(node.props?.children)) collect(child);
})(browserTree);
assert.ok(pills.some((pill) => pill.props.active === true), 'the current model is marked active');
assert.ok(pills.some((pill) => pill.props.children === 'deepseek-v4-pro' || pill.props.title === 'opencode-go/deepseek-v4-pro'), 'catalog models render as choices');

/** Find the pill whose title is one exact route. */
function pillFor(title) {
	return pills.find((pill) => pill.props.title === title);
}

pillFor('cheap/tiny').props.onClick();
assert.equal(injected.hooks.autoReviewModelCard.getSnapshot().provider.text, 'cheap', 'picking stages the provider');
assert.equal(injected.hooks.autoReviewModelCard.getSnapshot().model.text, 'tiny', 'picking stages the model');

pills.find((pill) => pill.props.active === false && pill.props.children === 'follow').props.onClick();
assert.equal(injected.hooks.autoReviewModelCard.getSnapshot().provider.text, '', 'follow clears the provider');
assert.equal(injected.hooks.autoReviewModelCard.getSnapshot().model.text, '', 'follow clears the model');

/** Flatten possibly nested child arrays. */
function flat(children) {
	if (children === undefined || children === null) return [];
	if (Array.isArray(children)) return children.flatMap(flat);
	return [children];
}

console.log('verify-client: all checks passed');
