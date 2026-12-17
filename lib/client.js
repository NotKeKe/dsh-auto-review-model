/**
 * dsh-auto-review-model — browser half.
 *
 * The Auto review model page on the Plugins page. It edits this bundle's own
 * Host row through the shared settings form: `configForms.get('auto-review-model')`
 * is the row's staged form scope, and the four fields are the volatile config
 * fields the Host schema declares, so saving commits them into the running row
 * without remounting it.
 *
 * A model browser sits between the fields and the save: the catalog comes from
 * the same Host-generation Remote the composer's model menu uses, and picking a
 * row only stages the two text fields — nothing is written until Save.
 *
 * This file is a hand-written bundle for `dsh.client`. It registers its factory
 * with the module loader and requires only platform modules, so it needs no
 * build step.
 */
window.__ModuleLoader__.load({
	id: "@local/dsh-auto-review-model",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const { jsx, jsxs } = require("react/jsx-runtime");
		const react = require("react");
		const primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		//#region locale
		/** Dictionary namespace owned by this page. */
		const NS = "autoReviewModel";
		/** Settings namespace: the Host Loader row id this form edits. */
		const SETTINGS_NS = "auto-review-model";
		/** Package name this page registers under on the Plugins page. */
		const BUNDLE = "@local/dsh-auto-review-model";
		/** English copy. */
		const en = {
			title: "Auto review model",
			description: "Choose the model that Auto review uses to vet each tool call; unset follows the session model.",
			follow: "Follow the session",
			fieldProvider: "Provider",
			hintProvider: "Leave empty to use the session's own provider.",
			fieldModel: "Model",
			hintModel: "Leave empty to use the session's model.",
			fieldEffort: "Reasoning effort",
			hintEffort: "Leave empty to keep the adapter default.",
			fieldBudget: "Output budget (maxTokens)",
			hintBudget: "0 or empty keeps the model default. A larger budget helps long tool calls whose decision JSON would otherwise be truncated.",
			choices: "Pick a model",
			hintChoices: "Picking a row only fills the two fields above; press Save to apply.",
			refresh: "Reload the catalog",
			loading: "Loading the model catalog…",
			loadFailed: "The model catalog could not be read: ",
			overridden: "Overridden",
			reset: "Reset",
			save: "Save",
			saving: "Saving…",
			saveFailed: "The deployment did not accept these values; they were left for you to correct.",
			readOnly: "This deployment stores settings read-only.",
			unavailable: "These settings are unavailable until the plugin row is loaded.",
			testTitle: "Test",
			checkSetting: "Check the configuration",
			copyTestCommand: "Copy /review-model test",
			copied: "Copied",
			hintTest: "\"Check the configuration\" only compares the fields with the model catalog and calls no model. To send one real reviewer request, run /review-model test in the composer.",
			checkFollowed: "Looks fine: following the session model (nothing overridden)",
			checkOk: "Looks fine",
			checkUnsaved: " (not saved yet)",
			checkNoCatalog: "The model catalog is not loaded yet; reload it above first.",
			checkUnknownProvider: "the catalog has no provider ",
			checkUnknownModel: "this provider has no model ",
			checkUnknownModelAny: "the catalog has no model ",
			checkWriteOnly: "Set a value to check it.",
			yes: "yes",
			no: "no"
		};
		/** Simplified Chinese copy. */
		const zh = {
			title: "Auto review 模型",
			description: "指定 Auto review 逐呼叫檢核使用的模型；未指定時跟隨 session。",
			follow: "跟隨 session",
			fieldProvider: "Provider",
			hintProvider: "留空表示跟隨 session 的 provider。",
			fieldModel: "Model",
			hintModel: "留空表示跟隨 session 的模型。",
			fieldEffort: "推理強度",
			hintEffort: "留空表示交給 adapter 預設（例如 high）。",
			fieldBudget: "輸出預算（maxTokens）",
			hintBudget: "0 或留空表示用模型預設；調大可緩解長工具呼叫導致 reviewer JSON 被截斷。",
			choices: "快速選擇模型",
			hintChoices: "點一下只會填入上面兩個欄位，按「儲存」才生效。",
			refresh: "重新讀取模型清單",
			loading: "正在讀取模型清單…",
			loadFailed: "無法讀取模型清單：",
			overridden: "已覆寫",
			reset: "重設",
			save: "儲存",
			saving: "儲存中…",
			saveFailed: "這組值沒有被接受，已保留供你修改。",
			readOnly: "本部署的設定是唯讀的。",
			unavailable: "插件列尚未載入，這些設定目前無法使用。",
			testTitle: "測試",
			checkSetting: "檢查設定",
			copyTestCommand: "複製 /review-model test",
			copied: "已複製",
			hintTest: "「檢查設定」只把欄位跟模型目錄比對，不會呼叫模型。要真的打一次模型，請在對話框執行 /review-model test。",
			checkFollowed: "設定看起來沒問題：跟隨 session（沒有指定模型）",
			checkOk: "設定看起來沒問題",
			checkUnsaved: "（尚未儲存）",
			checkNoCatalog: "模型目錄還沒載入，請先按「重新讀取模型清單」。",
			checkUnknownProvider: "模型目錄裡沒有這個 provider：",
			checkUnknownModel: "這個 provider 下沒有這個模型：",
			checkUnknownModelAny: "模型目錄裡沒有這個模型：",
			checkWriteOnly: "請先填值再檢查。",
			yes: "是",
			no: "否"
		};
		//#endregion
		//#region layout
		// Layout-only inline styles: colours, type and controls stay with the
		// primitives so the page follows the active theme.
		const sectionStyle = { display: "flex", flexDirection: "column", gap: "4px", margin: "2px 0 12px" };
		const captionStyle = { margin: 0, fontSize: "12px", opacity: 0.72 };
		const groupStyle = { display: "flex", flexDirection: "column", gap: "4px", marginTop: "6px" };
		const groupTitleStyle = { margin: 0, fontSize: "12px", opacity: 0.85 };
		const rowStyle = { display: "flex", flexWrap: "wrap", gap: "6px" };
		const asideStyle = { display: "flex", alignItems: "center", gap: "8px" };
		//#endregion
		//#region form model
		/** Field conversion specs: every reviewer field is text except the budget. */
		const SPECS = [
			primitives.settingsTextField("provider"),
			primitives.settingsTextField("model"),
			primitives.settingsTextField("reasoningEffort"),
			primitives.settingsNumberField("maxTokens")
		];
		/** The staged form over this row's settings namespace. */
		var CardController = class {
			/**
			 * @param scope - the shared configuration form for the `auto-review-model` namespace.
			 */
			constructor(scope) {
				this.form = new primitives.SettingsFormModel(scope, SPECS);
				this.actions = this.form.actions();
				this.store = this.form.bind(() => this.projection());
			}
			projection() {
				return {
					...this.form.shell(),
					provider: this.form.field("provider"),
					model: this.form.field("model"),
					reasoningEffort: this.form.field("reasoningEffort"),
					maxTokens: this.form.field("maxTokens")
				};
			}
			/** @returns the props the page's slot registration injects. */
			inject(loadCatalog) {
				return {
					hooks: { autoReviewModelCard: this.store },
					...this.actions,
					loadCatalog
				};
			}
			/** Release accepted-value subscriptions. */
			dispose() {
				this.form.dispose();
			}
		};
		//#endregion
		//#region page
		/**
		 * Render one labelled text field bound to the staged form.
		 * @param props - the page props and locale reader.
		 * @param name - the config field this control edits.
		 * @param label - the field's label.
		 * @param hint - the field's hint.
		 * @param state - the staged field state.
		 * @param extra - control options, such as `numeric`.
		 * @returns the field control.
		 */
		function field(props, name, label, hint, state, extra) {
			const t = props.t;
			return jsx(primitives.SettingsValueField, {
				id: `auto-review-model-${name}`,
				label: label,
				hint: hint,
				overriddenLabel: t("overridden"),
				resetLabel: t("reset"),
				disabled: !state.writable,
				text: state[name].text,
				overridden: state[name].overridden,
				invalid: state[name].invalid,
				onEdit: (text) => props.edit(name, text),
				onReset: () => props.resetField(name),
				...extra ?? {}
			});
		}
		/**
		 * Render the model browser that stages a provider/model pair.
		 * @param props - the page props, the loaded catalog, and the staged selection.
		 * @returns the browser, or its loading and failure lines.
		 */
		function ModelChoices(props) {
			const t = props.t;
			const catalog = props.catalog;
			const selectedProvider = props.state.provider.text.trim();
			const selectedModel = props.state.model.text.trim();
			const disabled = !props.state.writable;
			return jsxs("div", {
				style: sectionStyle,
				children: [
					jsxs("div", {
						style: asideStyle,
						children: [
							jsx("p", { style: captionStyle, children: t("choices") }),
							jsx(primitives.Button, {
								variant: "ghost",
								size: "sm",
								onClick: props.onRefresh,
								children: t("refresh")
							})
						]
					}),
					jsx("p", { style: captionStyle, children: t("hintChoices") }),
					jsxs("div", {
						style: rowStyle,
						children: [
							jsx(primitives.Pill, {
								active: selectedProvider === "" && selectedModel === "",
								disabled: disabled,
								onClick: props.onFollow,
								children: t("follow")
							}, "follow"),
							catalog.status === "loading" ? jsx("p", { style: captionStyle, children: t("loading") }) : null,
							catalog.status === "error" ? jsx("p", { style: captionStyle, children: `${t("loadFailed")}${catalog.error ?? ""}` }) : null
						]
					}),
					...(catalog.groups ?? []).map((group) => jsxs("div", {
						style: groupStyle,
						children: [
							jsx("p", { style: groupTitleStyle, children: group.name ?? group.id }),
							jsx("div", {
								style: rowStyle,
								children: group.models.map((model) => jsx(primitives.Pill, {
									active: selectedProvider === group.id && selectedModel === model.id,
									disabled: disabled,
									title: `${group.id}/${model.id}`,
									onClick: () => props.onPick(group.id, model.id),
									children: model.name ?? model.id
								}, `${group.id}/${model.id}`))
							})
						]
					}, `group:${group.id}`))
				]
			});
		}
		/**
		 * Compare the staged route with the live catalog. Pure: it calls no model.
		 * @param t - the page's locale reader.
		 * @param groups - the loaded catalog groups.
		 * @param state - the staged form snapshot.
		 * @returns the verdict line.
		 */
		function checkRoute(t, groups, state) {
			const provider = state.provider.text.trim();
			const model = state.model.text.trim();
			const unsaved = state.dirty ? t("checkUnsaved") : "";
			if (model === "") return `${t("checkFollowed")}${unsaved}`;
			if (!Array.isArray(groups) || groups.length === 0) return t("checkNoCatalog");
			const has = (group, id) => group.models.some((entry) => entry.id === id);
			if (provider === "") {
				return groups.some((group) => has(group, model))
					? `${t("checkOk")}：${model}（provider 跟隨 session）${unsaved}`
					: `${t("checkUnknownModelAny")}${model}${unsaved}`;
			}
			const group = groups.find((entry) => entry.id === provider);
			if (group === undefined) return `${t("checkUnknownProvider")}${provider}${unsaved}`;
			return has(group, model)
				? `${t("checkOk")}：${provider}/${model}${unsaved}`
				: `${t("checkUnknownModel")}${model}（provider ${provider}）${unsaved}`;
		}

		/**
		 * Render the page's test block: the free catalog check and the real probe hint.
		 * @param props - the locale reader, the staged state, and the loaded catalog.
		 * @returns the block with its verdict line.
		 */
		function TestSection(props) {
			const t = props.t;
			const [report, setReport] = react.useState(null);
			const [copied, setCopied] = react.useState(false);
			const check = () => setReport(checkRoute(t, props.groups, props.state));
			const copy = () => {
				try {
					Promise.resolve(primitives.writeClipboard("/review-model test")).then(() => {
						setCopied(true);
						globalThis.setTimeout?.(() => setCopied(false), 2000);
					}, () => setCopied(false));
				} catch {
					setCopied(false);
				}
			};
			return jsxs("div", {
				style: sectionStyle,
				children: [
					jsx("p", { style: captionStyle, children: t("testTitle") }),
					jsxs("div", {
						style: asideStyle,
						children: [
							jsx(primitives.Button, { variant: "ghost", size: "sm", onClick: check, children: t("checkSetting") }),
							jsx(primitives.Button, { variant: "ghost", size: "sm", onClick: copy, children: copied ? t("copied") : t("copyTestCommand") })
						]
					}),
					jsx("p", { style: captionStyle, children: t("hintTest") }),
					report === null ? null : jsx("p", { style: captionStyle, role: "status", children: report })
				]
			});
		}

		/**
		 * Render the Auto review model page: the four fields, the browser, the test
		 * block, and the save.
		 * @param props - the view asked for, locale copy, the form snapshot, its actions, and the catalog reader.
		 * @returns the one-liner, or the form.
		 */
		function AutoReviewModelCard(props) {
			const t = props.t;
			const state = props.useAutoReviewModelCard((snapshot) => snapshot);
			const [catalog, setCatalog] = react.useState({ status: "idle", groups: [], error: null });
			const load = () => {
				setCatalog({ status: "loading", groups: [], error: null });
				props.loadCatalog().then(
					(groups) => setCatalog({ status: "ready", groups, error: null }),
					(error) => setCatalog({ status: "error", groups: [], error: error instanceof Error ? error.message : String(error) })
				);
			};
			react.useEffect(() => {
				if (props.view === "page") load();
			}, [props.view]);
			if (props.view === "summary") return t("description");
			const children = [
				field(props, "provider", t("fieldProvider"), t("hintProvider"), state),
				field(props, "model", t("fieldModel"), t("hintModel"), state),
				jsx(ModelChoices, {
					t,
					state,
					catalog,
					onRefresh: load,
					onFollow: () => {
						props.resetField("provider");
						props.resetField("model");
					},
					onPick: (provider, model) => {
						props.edit("provider", provider);
						props.edit("model", model);
					}
				}, "browser"),
				field(props, "reasoningEffort", t("fieldEffort"), t("hintEffort"), state),
				field(props, "maxTokens", t("fieldBudget"), t("hintBudget"), state, { numeric: true }),
				jsx(TestSection, {
					t,
					state,
					groups: catalog.status === "ready" ? catalog.groups : []
				}, "test")
			];
			return jsx(primitives.SettingsForm, {
				labels: {
					unavailable: t("unavailable"),
					readOnly: t("readOnly"),
					saveFailed: t("saveFailed"),
					save: t("save"),
					saving: t("saving")
				},
				state,
				onSave: props.save,
				onDiscard: props.discard,
				children
			});
		}
		//#endregion
		//#region plugin
		/**
		 * Required client services (cordis fiber inject). `remote` is the root
		 * accessor and `remote.session` the namespace holding the catalog, so both
		 * are declared: the context proxy refuses the root segment otherwise
		 * ("cannot get property \"remote\" without inject").
		 */
		const inject = [
			"slots",
			"locale",
			"configForms",
			"remote",
			"remote.session"
		];
		/**
		 * Mount the Auto review model page while the Host serves its namespace.
		 * @param ctx - the browser plugin context.
		 */
		function apply(ctx) {
			const t = ctx.locale.bind(NS);
			ctx.effect(() => ctx.locale.register(NS, { zh, en }), "auto-review-model: dictionaries");
			const card = new CardController(ctx.configForms.get(SETTINGS_NS));
			ctx.effect(() => () => {
				card.dispose();
			}, "auto-review-model: form subscription");
			/**
			 * Read the Host-generation model catalog the composer's menu uses.
			 *
			 * The Remote method moved in DSH 0.2.3-alpha.3:
			 *   - 0.2.3+ (checked on 0.3.0-rc.3): `ctx.remote.models.catalog()`
			 *   - 0.2.2 and earlier:               `ctx.remote.session.modelCatalog()`
			 *
			 * Both return the same `{ ok, value: { groups } }` envelope. The new
			 * namespace is a Cordis child Service (`remote.models`) that does not
			 * exist on the older Hosts, so it must NOT be listed in `inject`:
			 * Cordis parks a plugin whose injected service is absent, and this page
			 * has to keep mounting on both generations. `ctx.get()` reads a service
			 * without that requirement; the old method stays as the fallback.
			 */
			const loadCatalog = async () => {
				let models;
				try {
					models = typeof ctx.get === "function" ? ctx.get("remote.models") : undefined;
				} catch {
					models = undefined;
				}
				const session = ctx.remote?.session;
				let response;
				if (typeof models?.catalog === "function") {
					response = await models.catalog();
				} else if (typeof session?.modelCatalog === "function") {
					response = await session.modelCatalog();
				} else {
					throw new Error("this deployment exposes neither remote.models.catalog() nor remote.session.modelCatalog()");
				}
				if (!response.ok) throw new Error(`${response.error.code}: ${response.error.message}`);
				return response.value.groups.map((group) => ({
					id: group.id,
					name: group.name ?? group.id,
					models: group.models.map((model) => ({
						id: model.id,
						name: model.name ?? model.id
					}))
				}));
			};
			ctx.effect(() => ctx.configForms.whileServed([SETTINGS_NS], () => ctx.slots.inject("plugins.bundle.config", () => ctx.slots.register({
				name: "plugins.bundle.config",
				key: BUNDLE,
				locale: NS,
				inject: () => card.inject(loadCatalog)
			}, AutoReviewModelCard))), "auto-review-model: page");
		}
		//#endregion
		exports.NS = NS;
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
