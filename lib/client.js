window.__ModuleLoader__.load({
	id: "@shliamb/dsh-telegram-bot",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let _deepseek_ai_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		let react_jsx_runtime = require("react/jsx-runtime");
		// src/client/locales.ts
		/** Settings-page copy for the Telegram bridge bundle. */
		const NS = "settings.telegramBot";
		const ru = {
			intro: "Токен бота хранится в защищённом хранилище DSH и никогда не показывается на странице. ID администратора — в настройках плагина.",
			token: "Токен бота",
			tokenHint: "Вставь новый токен, чтобы заменить сохранённый. Пустое поле оставляет текущий.",
			tokenConfigured: "настроен",
			tokenMissing: "не настроен",
			admin: "Твой Telegram ID",
			adminHint: "Числовой ID аккаунта Telegram, с которого можно управлять ботом.",
			adminPlaceholder: "например, 123456789",
			configure: "Настроить",
			save: "Сохранить",
			saving: "Сохраняю…",
			saved: "Сохранено. Бот перезапускает подключение.",
			invalidAdmin: "ID должен быть положительным целым числом.",
			saveFailed: "Не удалось сохранить. Попробуй ещё раз.",
			unavailable: "Настройки плагина сейчас недоступны.",
			loading: "Загружаю настройки…"
		};
		const en = {
			intro: "The bot token is stored in credentials and is never shown on this page. The admin Telegram ID is part of the plugin settings.",
			token: "Bot token",
			tokenHint: "Paste a new token to replace the stored one. An empty field keeps the current token.",
			tokenConfigured: "configured",
			tokenMissing: "not configured",
			admin: "Your Telegram ID",
			adminHint: "Numeric Telegram account ID allowed to control the bot.",
			adminPlaceholder: "for example, 123456789",
			configure: "Configure",
			save: "Save",
			saving: "Saving…",
			saved: "Saved. The bot is reconnecting.",
			invalidAdmin: "The ID must be a positive integer.",
			saveFailed: "Could not save. Please retry.",
			unavailable: "Plugin settings are unavailable right now.",
			loading: "Loading settings…"
		};
		// src/client/index.tsx
		/** Browser settings page for the Telegram bridge bundle. */
		const TOKEN_REF = "DSH_TELEGRAM_BOT_TOKEN";
		const CONFIG_NS = "telegram-bot";
		/** Head action on the bundle page: jump to the configuration block at its bottom. */
		function TelegramConfigureAction(props) {
			if (props.subject?.kind !== "bundle" || props.subject.pkg?.name !== "@shliamb/dsh-telegram-bot") return null;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
				variant: "outline",
				onClick: () => {
					document.querySelector("[data-plugin-config]")?.scrollIntoView({
						behavior: "smooth",
						block: "start"
					});
				},
				children: props.t("configure")
			});
		}
		/** Render the token + admin ID form inside the plugin's Plugins-tab detail page. */
		function TelegramSettings(props) {
			const { ctx, configForm, t } = props;
			if (props.view !== void 0 && props.view !== "page") return null;
			const tokenId = (0, react.useId)();
			const adminId = (0, react.useId)();
			const snapshot = (0, react.useSyncExternalStore)((listener) => configForm.subscribe(listener), () => configForm.getSnapshot());
			const currentAdmin = snapshot.value?.adminUserId;
			const [adminDraft, setAdminDraft] = (0, react.useState)(currentAdmin === void 0 ? "" : String(currentAdmin));
			const [tokenDraft, setTokenDraft] = (0, react.useState)("");
			const [credential, setCredential] = (0, react.useState)(void 0);
			const [busy, setBusy] = (0, react.useState)(false);
			const [notice, setNotice] = (0, react.useState)(void 0);
			(0, react.useEffect)(() => {
				setAdminDraft(currentAdmin === void 0 ? "" : String(currentAdmin));
			}, [currentAdmin]);
			(0, react.useEffect)(() => {
				let disposed = false;
				let sequence = 0;
				const refresh = async () => {
					const current = ++sequence;
					try {
						const result = await ctx.remote.credentials.describe([TOKEN_REF]);
						if (disposed || current !== sequence) return;
						if (result.ok) setCredential(result.value[TOKEN_REF]);
						else setNotice(t("saveFailed"));
					} catch {
						if (!disposed && current === sequence) setNotice(t("saveFailed"));
					}
				};
				refresh();
				const off = ctx.remote.$on("credentials/reference-updated", (ref) => {
					if (ref === TOKEN_REF) refresh();
				});
				return () => {
					disposed = true;
					off();
				};
			}, [ctx, t]);
			const unavailable = snapshot.status === "unavailable";
			const loading = snapshot.status === "loading";
			const tokenWritable = credential?.writable !== false;
			const adminWritable = snapshot.writable !== false;
			const tokenDisabled = busy || !tokenWritable;
			const adminDisabled = busy || loading || unavailable || !adminWritable;
			const save = async () => {
				const adminText = adminDraft.trim();
				let admin;
				if (adminText.length > 0) {
					admin = Number(adminText);
					if (!Number.isSafeInteger(admin) || admin <= 0) {
						setNotice(t("invalidAdmin"));
						return;
					}
				}
				const token = tokenDraft.trim();
				setBusy(true);
				setNotice(void 0);
				try {
					if (token.length > 0 && tokenWritable) {
						if (!(await ctx.remote.credentials.set(TOKEN_REF, token)).ok) {
							setNotice(t("saveFailed"));
							return;
						}
						setTokenDraft("");
						setCredential({
							configured: true,
							writable: true
						});
					}
					if (admin !== void 0 && admin !== currentAdmin) {
						if (!await configForm.set("adminUserId", admin)) {
							setNotice(t("saveFailed"));
							return;
						}
					}
					setNotice(t("saved"));
				} catch (error) {
					ctx.logger.warn(`telegram-bot settings save failed: ${String(error)}`);
					setNotice(t("saveFailed"));
				} finally {
					setBusy(false);
				}
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				style: {
					display: "grid",
					gap: "16px",
					maxWidth: "640px"
				},
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						style: {
							margin: 0,
							opacity: .78
						},
						children: t("intro")
					}),
					loading ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						style: {
							margin: 0,
							opacity: .7
						},
						children: t("loading")
					}) : null,
					unavailable ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						style: {
							margin: 0,
							color: "var(--dsh-color-danger, #d9534f)"
						},
						children: t("unavailable")
					}) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.SettingsSecretField, {
						id: tokenId,
						label: t("token"),
						hint: t("tokenHint"),
						text: tokenDraft,
						configured: credential?.configured === true,
						stateLabel: credential?.configured === true ? t("tokenConfigured") : t("tokenMissing"),
						disabled: tokenDisabled,
						onEdit: setTokenDraft
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.SettingsValueField, {
						id: adminId,
						label: t("admin"),
						hint: t("adminHint"),
						placeholder: t("adminPlaceholder"),
						numeric: true,
						text: adminDraft,
						overridden: false,
						invalid: false,
						overriddenLabel: "",
						resetLabel: "",
						invalidLabel: t("invalidAdmin"),
						disabled: adminDisabled,
						onEdit: setAdminDraft,
						onReset: () => {
							setAdminDraft("");
						}
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", { children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
						variant: "primary",
						disabled: busy,
						onClick: () => {
							save();
						},
						children: busy ? t("saving") : t("save")
					}) }),
					notice === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						role: "status",
						style: {
							margin: 0,
							opacity: .85
						},
						children: notice
					})
				]
			});
		}
		/** Client plugin name. */
		const name = "telegram-bot-settings";
		/** Services needed to mount the Plugins-tab configuration page. */
		const inject = [
			"slots",
			"locale",
			"remote",
			"remote.credentials",
			"configForms"
		];
		/** Register the browser page for the bundle's Plugins-tab detail view. */
		function apply(ctx) {
			const t = ctx.locale.bind(NS);
			ctx.effect(() => ctx.locale.register(NS, {
				ru,
				en
			}), "telegram-bot settings locale");
			const form = ctx.configForms.get(CONFIG_NS);
			const inject = () => ({
				ctx,
				configForm: form,
				t
			});
			ctx.effect(() => ctx.slots.inject("plugins.bundle.config", () => ctx.slots.register({
				name: "plugins.bundle.config",
				key: "@shliamb/dsh-telegram-bot",
				locale: NS,
				inject
			}, TelegramSettings)), "telegram-bot bundle settings");
			ctx.effect(() => ctx.slots.inject("plugins.row.config", () => ctx.slots.register({
				name: "plugins.row.config",
				key: "@shliamb/dsh-telegram-bot#telegram-bot",
				locale: NS,
				inject
			}, TelegramSettings)), "telegram-bot row settings");
			ctx.effect(() => ctx.slots.inject("plugins.detail.actions", () => ctx.slots.register({
				name: "plugins.detail.actions",
				id: "telegram-bot-configure",
				order: 10,
				locale: NS
			}, TelegramConfigureAction)), "telegram-bot configure action");
		}
		exports.apply = apply;
		exports.inject = inject;
		exports.name = name;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map