/**
 * MarkBLocked-core
 *
 * @author [[User:Dragoniez]]
 * @version 3.5.1
 *
 * @see https://ja.wikipedia.org/wiki/MediaWiki:Gadget-MarkBLocked-core.css – Style sheet
 * @see https://ja.wikipedia.org/wiki/MediaWiki:Gadget-MarkBLocked.js – Loader module
 *
 * Additional information:
 * @see https://ja.wikipedia.org/wiki/Help:MarkBLocked – About the jawiki gadget
 *
 * Global user script that uses this module:
 * @see https://meta.wikimedia.org/wiki/User:Dragoniez/MarkBLockedGlobal.js – Loader script
 * @see https://meta.wikimedia.org/wiki/User:Dragoniez/MarkBLockedGlobal – English help page
 * @see https://meta.wikimedia.org/wiki/User:Dragoniez/MarkBLockedGlobal/ja – Japanese help page
 *
 * To use this gadget on another (WMF) wiki, prepare a loader script for it.
 * Refer to the example loaders linked above, and see `ConstructorConfig` in:
 *
 * @see https://github.com/Dr4goniez/wiki-gadgets/blob/main/src/window/MarkBLocked.d.ts
 */
// @ts-check
/* global mw, OO */
// <nowiki>
// const MarkBLocked = (() => {
module.exports = (() => {

const VERSION = '3.5.1';

const wgNamespaceNumber = mw.config.get('wgNamespaceNumber');
const wgCanonicalSpecialPageName = mw.config.get('wgCanonicalSpecialPageName') || '';
const isCentralWiki = mw.config.get('wgWikiID') === 'metawiki';

class MarkBLocked {

	/**
	 * Initializes `MarkBLocked`.
	 *
	 * @param {ConstructorConfig} [cfg]
	 * @returns {JQuery.Promise<?MarkBLocked>}
	 */
	static init(cfg = {}) {
		// Require the user to be registered
		const wgUserId = mw.config.get('wgUserId');
		if (wgUserId === null || mw.config.get('wgUserIsTemp')) {
			console.warn('MarkBLocked: Only registered users may use MarkBLocked.');
			return $.Deferred().resolve(null).promise();
		}

		// Disallow a second run
		if (window.MarkBLockedLoaded) {
			console.error('MarkBLocked: MarkBLocked is loaded from multiple sources.');
			return $.Deferred().resolve(null).promise();
		}
		window.MarkBLockedLoaded = true;

		// Wait for dependent modules to get ready
		const isConfigPage = wgNamespaceNumber === -1 && /^(markblockedconfig|mblc)$/i.test(mw.config.get('wgTitle'));
		const isRCW = ['Recentchanges', 'Recentchangeslinked', 'Watchlist'].includes(wgCanonicalSpecialPageName);
		const modules = [
			'mediawiki.user',
			'mediawiki.api',
			'mediawiki.storage',
			'mediawiki.util',
			'mediawiki.Title',
			'mediawiki.jqueryMsg',
			'jquery.ui',
		];
		if (!isCentralWiki) {
			modules.push('mediawiki.ForeignApi');
		}
		if (isConfigPage || isRCW) {
			modules.push(
				'oojs-ui',
				'oojs-ui.styles.icons-moderation'
			);
		}

		return mw.loader.using(modules).then(() => {
			MarkBLocked.api = new mw.Api(this.getApiOptions());
			MarkBLocked.metaApi = isCentralWiki
				? MarkBLocked.api
				: new mw.ForeignApi('https://meta.wikimedia.org/w/api.php', this.getApiOptions());

			// Entry point
			return $.when(
				MarkBLocked.getInitializer(wgUserId),
				MarkBLocked.migrateConfig(cfg)
			);
		}).then((initializer) => {
			return $.when(
				// Missing messages only affect how partial block restrictions are described,
				// so don't let a failure here stop the markup altogether
				I18n.init(cfg, initializer.actionrestrictions).catch((code, info) => {
					console.warn('MarkBLocked: Failed to load some messages:', code, info);
				}),
				$.ready
			).then(() => initializer);
		}).then((initializer) => {
			const mbl = new MarkBLocked(cfg, initializer);

			if (isConfigPage) {
				mbl.createConfigInterface();
			} else {
				mbl.createPortletLink();

				// Handle the `wikipage.content` hook
				/**
				 * Timeout ID used to defer a `markup` call when needed.
				 * Cleared or reset depending on the DOM connection state of `$content`.
				 *
				 * @type {ReturnType<typeof setTimeout>=}
				 */
				let hookTimeout;

				/**
				 * Applies user link markup to the given content container.
				 *
				 * @param {JQuery<HTMLElement>} [$content] Defaults to `.mw-body-content` if not provided.
				 */
				const run = ($content = $('.mw-body-content')) => {
					hookTimeout = undefined; // Clear the hook timeout reference
					if (isRCW) {
						// Abort in-flight requests only on Special:RecentChanges or Special:Watchlist, where
						// `$content` is fully replaced on each dynamic page update. In these cases, any
						// .mbl-userlink anchors from the previous DOM are lost, so keeping pending HTTP requests
						// serves no purpose. On other pages, full DOM replacement is rare, and aborting may
						// prevent some user links from being processed. `collectLinks()` skips anchors already
						// marked with `.mbl-userlink`, so duplicate processing is safely avoided.
						mbl.abort();
					}
					mbl.markup($content, isRCW).catch(console.error);
				};

				/**
				 * Callback for `mw.hook('wikipage.content').add()`.
				 *
				 * @param {JQuery<HTMLElement>} $content The container with potentially updated content.
				 */
				const hookHandler = ($content) => {
					const isConnected = $content[0] && $content[0].isConnected;
					if (isConnected) {
						clearTimeout(hookTimeout); // Cancel any pending fallback `run()` call
						if ($content.find('a').length) {
							run($content);
						}
					} else if (typeof hookTimeout !== 'number') {
						// Ensure that `run()` is called at least once, even if all `wikipage.content` events
						// are triggered on disconnected elements
						hookTimeout = setTimeout(run, 100);
					}
				};

				LinkMarker.initTooltip();
				mw.hook('wikipage.content').add(hookHandler);

				mbl.handleIpReveals(initializer.userrights, isRCW);

				// Add a toggle button on RCW
				if (isRCW) {
					mbl.createToggleButton(hookHandler);
				}
			}

			return mbl;
		}).catch((...err) => {
			console.error(err);
			return null;
		});
	}

	/**
	 * Gets API options to initialize a `mw.Api` instance.
	 *
	 * This method adds an `Api-User-Agent` header and sets the default query parameters of:
	 * ```
	 * {
	 *   action: 'query',
	 *   format: 'json',
	 *   formatversion: '2'
	 * }
	 * ```
	 *
	 * @returns {mw.Api.Options}
	 * @private
	 */
	static getApiOptions() {
		return {
			ajax: {
				headers: {
					'Api-User-Agent': `MarkBLocked-core/${VERSION} (https://ja.wikipedia.org/wiki/MediaWiki:Gadget-MarkBLocked-core.js)`,
				},
			},
			parameters: {
				action: 'query',
				format: 'json',
				formatversion: '2',
			},
		};
	}

	/**
	 * Migrates the config saved under the legacy option key to the default option key, if applicable.
	 *
	 * The migration is skipped when a custom option key is in use, in which case the legacy config
	 * is left untouched.
	 *
	 * @param {ConstructorConfig} cfg
	 * @returns {JQuery.Promise<void>}
	 * @private
	 */
	static migrateConfig(cfg) {
		const oldOptionKey = 'userjs-gmbl-preferences';
		/** @type {?string} */
		const oldCfgStr = mw.user.options.get(oldOptionKey);
		if (
			!oldCfgStr ||
			(cfg.optionKey !== undefined && cfg.optionKey !== MarkBLocked.DEFAULT_OPTION_KEY) ||
			mw.user.options.get(MarkBLocked.DEFAULT_OPTION_KEY)
		) {
			return $.Deferred().resolve().promise();
		}

		const options = {
			[oldOptionKey]: null,
			[MarkBLocked.DEFAULT_OPTION_KEY]: oldCfgStr,
		};
		return MarkBLocked.api.saveOptions(options).then(() => {
			mw.user.options.set(options);
		}).catch((code, err) => {
			console.warn('MarkBLocked: Failed to migrate the legacy config:', code, err);
		});
	}

	/**
	 * Loads initial user and site metadata from cache or via MediaWiki API.
	 *
	 * Attempts to retrieve cached initializer values from `mw.storage`.
	 * If any are missing or invalid, it makes an API request to fetch the data.
	 * If a request fails, safe defaults are used for the missing data instead, so the returned promise
	 * never rejects.
	 *
	 * @param {number} userId The context user's ID.
	 * @returns {JQuery.Promise<Initializer>} A promise that resolves to the initializer object.
	 * @private
	 */
	static getInitializer(userId) {
		const prefix = MarkBLocked.STORAGE_KEY_PREFIX;
		/**
		 * @type {Record<keyof Initializer, string>}
		 */
		const storageKeys = {
			actionrestrictions: prefix + 'actionrestrictions',
			specialpagealiases: prefix + 'specialpagealiases',
			userrights: prefix + 'userrights-' + userId,
			userrights_meta: prefix + 'userrights_meta-' + userId,
		};
		/**
		 * @type {Partial<Initializer>}
		 */
		const initializer = {
			actionrestrictions: undefined,
			specialpagealiases: undefined,
			userrights: undefined,
			userrights_meta: undefined,
		};

		let needsActionRestrictions = false;
		let needsSiteInfo = false;
		let needsUserRights = false;
		let needsMetaUserRights = false;

		/** @type {Set<keyof SpecialPageAliases>} */
		const canonicalSpecialPageNames = new Set([
			'Contributions',
			'IPContributions',
			'GlobalContributions',
			'CentralAuth',
		]);

		/** @type {string[]|false|null} */
		const cachedActions = mw.storage.getObject(storageKeys.actionrestrictions);
		if (isStringArray(cachedActions)) {
			initializer.actionrestrictions = cachedActions;
		} else {
			needsActionRestrictions = true;
		}

		/** @type {Initializer['specialpagealiases']|false|null} */
		const cachedSPAliases = mw.storage.getObject(storageKeys.specialpagealiases);
		if (
			cachedSPAliases && $.isPlainObject(cachedSPAliases) &&
			typedKeys(cachedSPAliases).every((key) => (
				canonicalSpecialPageNames.has(key) && isStringArray(cachedSPAliases[key])
			))
		) {
			initializer.specialpagealiases = cachedSPAliases;
		} else {
			needsSiteInfo = true;
		}

		/** @type {string[]|false|null} */
		const cachedRights = mw.storage.getObject(storageKeys.userrights);
		if (isStringArray(cachedRights)) {
			initializer.userrights = new Set(cachedRights);
		} else {
			needsUserRights = true;
		}

		/** @type {string[]|false|null} */
		const cachedRightsMeta = mw.storage.getObject(storageKeys.userrights_meta);
		if (isStringArray(cachedRightsMeta)) {
			initializer.userrights_meta = new Set(cachedRightsMeta);
		} else {
			needsMetaUserRights = true;
		}

		// On the central wiki, both permission sets are identical
		if (isCentralWiki && needsMetaUserRights && initializer.userrights) {
			initializer.userrights_meta = new Set(initializer.userrights);
			needsMetaUserRights = false;
		}

		/** @type {JQuery.Promise<void>[]} */
		const requests = [];
		/**
		 * Logs a failed request without rejecting, so that the other requests can still complete.
		 *
		 * @param {string} code
		 * @param {unknown} err
		 */
		const logFailure = (code, err) => {
			console.warn('MarkBLocked: Failed to fetch initialization data:', code, err);
		};

		if (needsActionRestrictions) {
			requests.push(
				this.api.get({
					action: 'paraminfo',
					modules: 'block',
				}).then(/** @param {ApiResponse} res */ (res) => {
					const mod = res && res.paraminfo && res.paraminfo.modules && res.paraminfo.modules[0];
					if (!mod || mod.name !== 'block') {
						return;
					}

					for (const { name, type } of mod.parameters) {
						if (name === 'actionrestrictions' && Array.isArray(type)) {
							const actions = type;
							mw.storage.setObject(storageKeys.actionrestrictions, actions, daysInSeconds(7));
							initializer.actionrestrictions = actions;
							break;
						}
					}
				}).catch(logFailure)
			);
		}

		if (needsSiteInfo || needsUserRights) {
			/**
			 * @type {{
			 *   meta?: ('siteinfo' | 'userinfo')[];
			 *   uiprop?: 'rights';
			 *   siprop?: 'specialpagealiases';
			 * }}
			 */
			const params = Object.create(null);

			if (needsSiteInfo) {
				params.meta = ['siteinfo'];
				params.siprop = 'specialpagealiases';
			}

			if (needsUserRights) {
				params.meta = params.meta || [];
				params.meta.push('userinfo');
				params.uiprop = 'rights';
			}

			requests.push(
				this.api.get(params).then(/** @param {ApiResponse} res */ ({ query }) => {
					if (!query) {
						return;
					}

					const specialpagealiases = query.specialpagealiases;
					if (specialpagealiases) {
						const data = Object.create(null);

						specialpagealiases.forEach(({ realname, aliases }) => {
							const name = /** @type {keyof SpecialPageAliases} */ (realname);
							if (canonicalSpecialPageNames.has(name)) {
								data[name] = aliases.filter((el) => el !== name);
							}
						});

						initializer.specialpagealiases = data;
						mw.storage.set(
							storageKeys.specialpagealiases,
							JSON.stringify(data),
							daysInSeconds(3)
						);
					}

					let userrights = query.userinfo && query.userinfo.rights;
					if (userrights) {
						userrights = userrights.filter((r) => MarkBLocked.USED_PERMISSIONS.has(r));
						initializer.userrights = new Set(userrights);

						mw.storage.set(
							storageKeys.userrights,
							JSON.stringify(userrights),
							daysInSeconds(1)
						);

						if (isCentralWiki) {
							initializer.userrights_meta = new Set(userrights);
						}
					}
				}).catch(logFailure)
			);
		}

		if (needsMetaUserRights && !isCentralWiki) {
			requests.push(
				this.metaApi.get({
					meta: 'userinfo',
					uiprop: 'rights',
				}).then(/** @param {ApiResponse} res */ ({ query }) => {
					let userrights = query && query.userinfo && query.userinfo.rights;

					if (userrights) {
						userrights = userrights.filter((r) => MarkBLocked.USED_PERMISSIONS.has(r));
						initializer.userrights_meta = new Set(userrights);

						mw.storage.set(
							storageKeys.userrights_meta,
							JSON.stringify(userrights),
							daysInSeconds(1)
						);
					}
				}).catch(logFailure)
			);
		}

		/**
		 * Fills in safe defaults for any data that couldn't be retrieved. These defaults are not cached,
		 * so the retrieval is retried on the next page load.
		 *
		 * @returns {Initializer}
		 */
		const withDefaults = () => {
			const missing = typedKeys(initializer).filter((key) => initializer[key] === undefined);
			if (missing.length) {
				console.warn('MarkBLocked: Falling back to defaults for: ' + missing.join(', '));
			}
			return {
				// Partial block restrictions on actions will be described generically
				actionrestrictions: initializer.actionrestrictions || [],
				// The constructor fills in hardcoded aliases for an empty object
				specialpagealiases: initializer.specialpagealiases || {},
				// Without "apihighlimits", the lower API limits are used
				userrights: initializer.userrights || new Set(),
				userrights_meta: initializer.userrights_meta || new Set(),
			};
		};

		if (!requests.length) {
			return $.Deferred().resolve(withDefaults()).promise();
		}

		return $.when(...requests).then(withDefaults);
	}

	/**
	 * Handles post-processing of temporary account IP reveals, allowing the script to mark revealed IPs.
	 *
	 * @param {Set<string>} rights
	 * @param {boolean} isRCW
	 * @private
	 */
	handleIpReveals(rights, isRCW) {
		if (!rights.has('checkuser-temporary-account')) {
			return;
		}

		// Override $.fn.replaceWith to intercept IP reveals
		const ipRevealHook = mw.hook('userjs.markblocked.ipreveal');
		const originalReplaceWith = $.fn.replaceWith;
		$.fn.replaceWith = function () {
			if (this.hasClass('ext-checkuser-tempaccount-reveal-ip-button')) {
				/** @type {JQuery<HTMLElement>} */
				const $arg0 = arguments[0];
				if (
					$arg0 instanceof $ &&
					$arg0.hasClass('ext-checkuser-tempaccount-reveal-ip') &&
					$arg0.children('a.ext-checkuser-tempaccount-reveal-ip-anchor').length
				) {
					ipRevealHook.fire($arg0);
				}
			}
			// @ts-expect-error The use of `arguments` is fine here
			return originalReplaceWith.apply(this, arguments);
		};

		// Handle the IP reveal hook
		/**
		 * @type {ReturnType<typeof setTimeout>=}
		 */
		let revealHookTimeout;
		/**
		 * @type {JQuery<HTMLElement>}
		 */
		let $batchRevealed = $([]);

		// When a new IP element is revealed, queue it for batch markup
		ipRevealHook.add(/** @param {JQuery<HTMLElement>} $element */ ($element) => {
			if (!this.enabled) {
				return;
			}
			$batchRevealed = $batchRevealed.add($element);
			clearTimeout(revealHookTimeout);

			// Delay execution to allow batching multiple IP reveals within 100ms
			revealHookTimeout = setTimeout(() => {
				const $revealed = $batchRevealed;
				$batchRevealed = $([]);
				if (this.enabled) { // MarkBLocked may have been disabled while waiting
					this.markup($revealed, isRCW);
				}
			}, 100);
		});
	}

	/**
	 * Private constructor. Called only by {@link MarkBLocked.init}.
	 *
	 * @param {ConstructorConfig} cfg
	 * @param {Initializer} initializer
	 * @private
	 * @requires mediawiki.api
	 * @requires mediawiki.ForeignApi
	 * @requires mediawiki.user
	 */
	constructor(cfg, initializer) {
		const {
			specialpagealiases: aliasMap,
			userrights,
			userrights_meta,
		} = initializer;

		if ($.isEmptyObject(aliasMap)) {
			// Defensive: This object should never be empty
			console.warn('Detected an empty object for "initializer.specialpagealiases".');
			Object.assign(aliasMap, {
				Contributions: ['Contribs'],
				CentralAuth: ['GlobalAccount', 'CA'],
				IPContributions: ['IPContribs'],
				GlobalContributions: ['GlobalContribs'],
			});
		}

		// Show warnings for invalid config properties, if any
		const validKeys = new Set(['defaultOptions', 'optionKey', 'globalize', 'i18n', 'lang']);
		const invalidKeys = Object.keys(cfg).reduce(/** @param {string[]} acc */ (acc, key) => {
			if (!validKeys.has(key)) {
				acc.push(key);
			}
			return acc;
		}, []);
		if (invalidKeys.length) {
			console.error('MarkBLocked: Detected invalid constructor options: ' + invalidKeys.join(', '));
		}

		// User options
		/**
		 * The key of `mw.user.options`.
		 *
		 * @type {string}
		 * @readonly
		 * @private
		 */
		this.optionKey = cfg.optionKey || MarkBLocked.DEFAULT_OPTION_KEY;
		/**
		 * @type {UserOptions}
		 * @readonly
		 * @private
		 */
		this.options = (() => {
			const defaultOptions = Object.assign({
				genportlet: true,
				rangeblocks: false,
				g_locks: false,
				g_blocks: false,
				g_rangeblocks: false,
			}, cfg.defaultOptions);
			/** @type {string} */
			const optionsStr = mw.user.options.get(this.optionKey) || '{}';
			/** @type {Record<string, boolean>} */
			let options;
			try {
				options = JSON.parse(optionsStr);
				// For backwards compatibility
				if (options.localips) {
					options.rangeblocks = options.localips;
					delete options.localips;
				}
				if (options.globalusers) {
					options.g_locks = options.globalusers;
					delete options.globalusers;
				}
				if (options.globalips) {
					options.g_rangeblocks = options.globalips;
					delete options.globalips;
				}
			} catch (err) {
				console.error(err);
				options = defaultOptions;
			}
			/** @type {UserOptions} */
			const ret = Object.assign(defaultOptions, options);
			if (ret.g_rangeblocks) {
				// g_blocks must be enabled when g_rangeblocks is enabled
				ret.g_blocks = true;
			}
			return ret;
		})();

		/**
		 * @type {boolean}
		 * @readonly
		 * @private
		 */
		this.globalize = !!cfg.globalize;
		console.log('MarkBLocked globalization: ' + this.globalize);

		/**
		 * @type {LinkRegex}
		 * @readonly
		 * @private
		 */
		this.regex = (() => {
			// Collect namespace aliases
			const wgNamespaceIds = mw.config.get('wgNamespaceIds'); // { "special": -1, "user": 2, ... }
			const nsAliases = {
				special: /** @type {string[]} */ ([]),
				user: /** @type {string[]} */ ([]),
			};
			for (const alias in wgNamespaceIds) {
				const nsId = wgNamespaceIds[alias];
				const escaped = mw.util.escapeRegExp(alias);
				switch (nsId) {
					case -1:
						nsAliases.special.push(escaped);
						break;
					case 2:
					case 3:
						nsAliases.user.push(escaped);
				}
			}

			// Process special page aliases
			const /** @type {string[]} */ spAliases = [];
			const /** @type {string[]} */ spAliasesOverrideTarget = [];
			for (const realname of typedKeys(aliasMap)) {
				const aliases = aliasMap[realname];
				if (Array.isArray(aliases)) {
					const escaped = [realname, ...aliases].map(mw.util.escapeRegExp);
					spAliases.push(...escaped);
					if (realname === 'CentralAuth') {
						// The &target= query parameter is overridden by the subpage target on this page
						spAliasesOverrideTarget.push(...escaped);
					}
				}
			}

			const rSpecial = `(?:${nsAliases.special.join('|')}):(?:${spAliases.join('|')})`;
			const rSpecialNoTarget = `(?:${nsAliases.special.join('|')}):(?:${spAliasesOverrideTarget.join('|')})`;
			const rUser = `(?:${nsAliases.user.join('|')}):`;
			return {
				article: new RegExp(
					mw.util.escapeRegExp(mw.config.get('wgArticlePath')).replace('\\$1', '([^#?]+)')
				),
				script: new RegExp(
					mw.util.escapeRegExp(mw.config.get('wgScript')) + '.*?[?&]title=([^#&]+)'
				),
				special: new RegExp(`^${rSpecialNoTarget}($|/)`, 'i'),
				user: new RegExp(`^(?:${rSpecial}/|${rUser})([^/#]+|[a-f\\d:\\.]+/\\d\\d)$`, 'i'),
			};
		})();

		/**
		 * The maximum number of batch parameter values for the API.
		 *
		 * @type {Record<'local' | 'meta', number>}
		 * @readonly
		 * @private
		 */
		this.apilimit = {
			local: userrights.has('apihighlimits') ? 500 : 50,
			meta: userrights_meta.has('apihighlimits') ? 500 : 50,
		};

		/**
		 * @type {LinkMarker}
		 * @readonly
		 * @private
		 */
		this.linkMarker = new LinkMarker();

		/**
		 * Whether markup is currently enabled. Temporarily turned off via the toggle button on RCW.
		 *
		 * @type {boolean}
		 * @private
		 */
		this.enabled = true;
	}

	/**
	 * @type {typeof I18n.newFromKey}
	 */
	msg(key, ...parameters) {
		return I18n.newFromKey(key, ...parameters);
	}

	/**
	 * Replaces the page content with the MarkBLocked config interface.
	 *
	 * @returns {void}
	 * @private
	 * @requires oojs-ui
	 * @requires oojs-ui.styles.icons-moderation
	 * @requires mediawiki.api
	 * @requires mediawiki.user
	 */
	createConfigInterface() {
		document.title = 'MarkBLockedConfig - ' + mw.config.get('wgSiteName');

		// Collect DOM elements
		const heading = document.querySelector('.mw-first-heading');
		const content = document.querySelector('.mw-body-content');
		if (!(heading instanceof HTMLElement) || !(content instanceof HTMLElement)) {
			mw.notify(this.msg('config-notify-notloaded').plain());
			return;
		}
		heading.textContent = this.msg('config-label-heading').plain();

		// Transparent overlay of the container used to make elements in it unclickable
		const $overlay = $('<div>');

		// General options
		const genportlet = new OO.ui.CheckboxInputWidget({
			selected: this.options.genportlet,
		});
		const fsGeneral = new OO.ui.FieldsetLayout({
			label: this.msg('config-label-fsgeneral').plain(),
			items: [
				new OO.ui.FieldLayout(genportlet, {
					label: this.msg('config-label-genportlet').plain(),
					align: 'inline',
				}),
			],
		});

		// Markup options
		const rangeblocks = new OO.ui.CheckboxInputWidget({
			selected: this.options.rangeblocks,
		});
		const g_locks = new OO.ui.CheckboxInputWidget({
			selected: this.options.g_locks,
		});
		const g_blocks = new OO.ui.CheckboxInputWidget({
			selected: this.options.g_blocks,
		});
		const g_rangeblocks = new OO.ui.CheckboxInputWidget({
			selected: this.options.g_rangeblocks,
			disabled: !g_blocks.isSelected(),
		});
		g_blocks.on('change', () => {
			if (!g_blocks.isSelected()) {
				g_rangeblocks.setSelected(false).setDisabled(true);
			} else {
				g_rangeblocks.setDisabled(false);
			}
		});
		const fsMarkup = new OO.ui.FieldsetLayout({
			label: this.msg('config-label-fsmarkup').plain(),
			help: this.msg('config-help-resources').plain(),
			helpInline: true,
			items: [
				new OO.ui.FieldLayout(rangeblocks, {
					label: I18n.exclaim('config-label-rangeblocks'),
					align: 'inline',
				}),
				new OO.ui.FieldLayout(g_locks, {
					label: I18n.exclaim('config-label-g_locks', true),
					align: 'inline',
				}),
				new OO.ui.FieldLayout(g_blocks, {
					label: I18n.exclaim('config-label-g_blocks', true),
					align: 'inline',
				}),
				new OO.ui.FieldLayout(g_rangeblocks, {
					label: I18n.exclaim('config-label-g_rangeblocks'),
					align: 'inline',
					help: this.msg('config-help-g_rangeblocks').plain(),
					helpInline: true,
				}),
			],
		});

		// Save button
		const saveButton = new OO.ui.ButtonWidget({
			id: 'mblc-save',
			label: this.msg('config-label-save').plain(),
			icon: 'bookmarkOutline',
			flags: ['primary', 'progressive'],
		}).on('click', () => {
			$overlay.show();

			// Change the save button's label
			saveButton.setIcon(null).setLabel(
				$('<span>')
					.append(
						$('<img>')
							.prop('src', '//upload.wikimedia.org/wikipedia/commons/4/42/Loading.gif')
							.css({
								verticalAlign: 'middle',
								height: '1em',
								border: '0',
								marginRight: '1em',
							}),
							document.createTextNode(this.msg('config-label-saving').plain())
					)
			);

			// Get config
			const /** @type {UserOptions} */ cfg = {
				genportlet: genportlet.isSelected(),
				rangeblocks: rangeblocks.isSelected(),
				g_locks: g_locks.isSelected(),
				g_blocks: g_blocks.isSelected(),
				g_rangeblocks: g_rangeblocks.isSelected(),
			};
			const cfgStr = JSON.stringify(cfg);

			// Save config
			MarkBLocked.api.postWithToken('csrf', {
				action: this.globalize ? 'globalpreferences' : 'options',
				optionname: this.optionKey,
				optionvalue: cfgStr,
			}).then(() => {
				mw.user.options.set(this.optionKey, cfgStr);
				return null;
			}).catch(/** @param {string} code */ (code, err) => {
				console.warn(err);
				return code;
			}).then(/** @param {?string} err */ (err) => {
				if (err) {
					mw.notify(this.msg('config-notify-savefailed').plain() + '(' + err + ')', { type: 'error' });
				} else {
					mw.notify(this.msg('config-notify-savedone').plain(), { type: 'success' });
				}
				saveButton.setIcon('bookmarkOutline').setLabel(this.msg('config-label-save').plain());
				$overlay.hide();
			});
		});

		// Construct the config body
		$(content).empty().append(
			$('<div>')
				.prop('id', 'mblc-container')
				.append(
					$('<div>')
						.prop('id', 'mblc-optionfield')
						.append(
							fsGeneral.$element,
							fsMarkup.$element
						),
					saveButton.$element
				),
			$overlay
				.prop('id', 'mblc-container-overlay')
				.hide()
		);
	}

	/**
	 * Creates a portlet link to the config page.
	 *
	 * @returns {void}
	 * @private
	 * @requires mediawiki.util
	 */
	createPortletLink() {
		if (this.options.genportlet) {
			const portlet = mw.util.addPortletLink(
				document.getElementById('p-tb') ? 'p-tb' : 'p-personal', // p-tb doesn't exist on minerva
				mw.util.getUrl('Special:MarkBLockedConfig'),
				this.msg('portlet-text').plain(),
				'ca-mblc',
				this.msg('portlet-title').plain()
			);
			if (!portlet) {
				console.error('Failed to create a portlet link for MarkBLocked.');
			}
		}
	}

	/**
	 * Aborts all unfinished requests issued by the MarkBLocked class instance.
	 *
	 * @returns {MarkBLocked}
	 * @private
	 */
	abort() {
		MarkBLocked.api.abort();
		if (MarkBLocked.metaApi !== MarkBLocked.api) {
			MarkBLocked.metaApi.abort();
		}
		MarkBLocked.abortHook.fire();
		return this;
	}

	/**
	 * Creates a button to enable/disable MarkBLocked.
	 *
	 * This is for Special:Recentchanges and Special:Watchlist, where {@link markup} is called repeatedly when
	 * the page content is updated.
	 *
	 * @param {($content: JQuery<HTMLElement>) => void} hookHandler A function to (un)bind to the `wikipage.content` hook.
	 * @returns {void}
	 * @private
	 */
	createToggleButton(hookHandler) {
		let /** @type {?string} */ selector = null;
		switch (wgCanonicalSpecialPageName) {
			case 'Recentchanges':
				selector = '.mw-rcfilters-ui-cell.mw-rcfilters-ui-rcTopSectionWidget-savedLinks';
				break;
			case 'Recentchangeslinked':
				selector = '.mw-rcfilters-ui-cell.mw-rcfilters-ui-rclTopSectionWidget-savedLinks';
				break;
			case 'Watchlist':
				selector = '.mw-rcfilters-ui-cell.mw-rcfilters-ui-watchlistTopSectionWidget-savedLinks';
		}
		if (selector === null) {
			return;
		}

		const toggle = new OO.ui.ButtonWidget({
			id: 'mbl-toggle',
			label: 'MBL',
			icon: 'unLock',
			flags: 'progressive',
			title: this.msg('toggle-title-enabled').plain(),
		}).on('click', () => {
			const disable = toggle.getFlags().includes('progressive');
			this.enabled = !disable;
			let icon, title, hookToggle, msg;
			if (disable) {
				icon = 'lock';
				title = this.msg('toggle-title-disabled').plain();
				hookToggle = mw.hook('wikipage.content').remove;
				msg = this.msg('toggle-notify-disabled').plain();
				$('.mbl-userlink').each(function () {
					const $el = $(this);

					// Remove all classes starting with 'mbl-'
					const mblClasses = this.className.match(/(^|\s)mbl-\S+/g);
					if (mblClasses) {
						$el.removeClass(mblClasses.map((el) => el.trim()).join(' '));
					}

					// Remove the tooltip; the delegated tooltip widget no longer matches this link
					LinkMarker.removeTooltipEntries(/** @type {HTMLAnchorElement} */ (this));
				});
			} else {
				icon = 'unLock';
				title = this.msg('toggle-title-enabled').plain();
				hookToggle = mw.hook('wikipage.content').add;
				msg = this.msg('toggle-notify-enabled').plain();
			}
			toggle
				.setFlags({ progressive: !disable, destructive: disable })
				.setIcon(icon)
				.setTitle(title);
			hookToggle(hookHandler);
			mw.notify(msg);
		});

		$(selector).eq(0).before(
			$('<div>')
				.prop('id', 'mbl-toggle-wrapper')
				.append(toggle.$element)
		);
	}

	/**
	 * Marks up user links.
	 *
	 * @param {JQuery<HTMLElement>} $content
	 * @param {boolean} isRCW
	 * @returns {Promise<void>}
	 * @private
	 * @requires mediawiki.util
	 * @requires mediawiki.api
	 * @requires mediawiki.ForeignApi
	 */
	async markup($content, isRCW) {
		if (!this.options.g_blocks && this.options.g_rangeblocks) {
			throw new Error('g_rangeblocks is unexpectedly turned on when g_blocks is turned off.');
		}

		// Collect user links
		const { userLinks, users, ips, temps } = this.collectLinks($content, isRCW);
		if (!userLinks.size) {
			console.log('MarkBLocked', {
				$content,
				links: 0,
			});
			return;
		}
		const usersArr = [...users];
		const allUsers = usersArr.concat([...ips], [...temps]);

		// Start markup
		const [blockedUsers, globallyBlockedUsers, globallyLockedUsers] = await Promise.all([
			this.bulkMarkupBlocks('local', userLinks, allUsers),
			this.bulkMarkupBlocks('global', userLinks, this.options.g_blocks ? allUsers : []),
			this.bulkMarkupGlobalLocks(userLinks, this.options.g_locks ? usersArr : []),
		]);

		if (blockedUsers === null || globallyBlockedUsers === null || globallyLockedUsers === null) {
			// Aborted
			return;
		}
		console.log('MarkBLocked', {
			$content,
			links: Array.from(userLinks.values()).reduce((sum, arr) => sum + arr.length, 0),
			user_registered: users.size,
			user_ip: ips.size,
			user_temporary: temps.size,
		});

		// Create a batch array for additional markup
		const /** @type {BatchObject[]} */ batchArray = [];

		if (blockedUsers && this.options.rangeblocks) {
			const remainingIps = filterSet(ips, (ip) => !blockedUsers.has(ip));
			remainingIps.forEach((ip) => {
				batchArray.push({
					username: ip,
					params: {
						list: 'blocks',
						bkip: ip,
						bkprop: 'user|by|timestamp|expiry|reason|flags|restrictions',
					},
					callback: (res) => {
						const blocks = (res && res.query && res.query.blocks) || [];

						for (const { user, by, expiry, timestamp, reason, partial, restrictions, deferred } of blocks) {
							if (!user) {
								continue; // Autoblocks have no target name (not expected for bkip)
							}
							const markerData = this.linkMarker.createMarkerData({
								domain: 'local',
								by,
								expiry,
								timestamp,
								reason,
								restrictions: LinkMarker.normalizeRestrictions(partial, restrictions),
								range: LinkMarker.getRangeFromTarget(user),
								deferred: !!deferred,
							});
							LinkMarker.applyMarkup(userLinks, ip, markerData);
						}
					},
				});
			});
		}
		if (globallyBlockedUsers && this.options.g_rangeblocks) {
			const remainingIps = filterSet(ips, (ip) => !globallyBlockedUsers.has(ip));
			remainingIps.forEach((ip) => {
				batchArray.push({
					username: ip,
					params: {
						list: 'globalblocks',
						bgip: ip,
						bgprop: 'target|by|timestamp|expiry|reason|localstatus',
					},
					callback: (res) => {
						const globalblocks = (res && res.query && res.query.globalblocks) || [];

						for (const { target, by, expiry, timestamp, reason, localstatus } of globalblocks) {
							// Skip global blocks that are locally disabled on this wiki
							if (localstatus === 'disabled') {
								continue;
							}
							const markerData = this.linkMarker.createMarkerData({
								domain: 'global',
								by,
								expiry,
								timestamp,
								reason,
								restrictions: undefined,
								range: LinkMarker.getRangeFromTarget(target),
							});
							LinkMarker.applyMarkup(userLinks, ip, markerData);
						}
					},
				});
			});
		}

		if (batchArray.length) {
			await this.batchRequest(batchArray);
		}
	}

	/**
	 * @typedef {Map<string, HTMLAnchorElement[]>} UserLinks
	 * @typedef {{ userLinks: UserLinks; users: Set<string>; ips: Set<string>; temps: Set<string>; }} LinkObject
	 */
	/**
	 * Collects user links to mark up.
	 *
	 * @param {JQuery<HTMLElement>} $content
	 * @param {boolean} isRCW
	 * @returns {LinkObject}
	 * @private
	 * @requires mediawiki.util
	 * @requires mediawiki.Title
	 */
	collectLinks($content, isRCW) {
		// Get all anchors in the content
		let $anchors = $content.find('a');
		const $pNamespaces = $('#p-associated-pages, #p-namespaces, .skin-monobook #ca-nstab-user, .skin-monobook #ca-talk');
		if ($pNamespaces.length && !$content.find($pNamespaces).length && [2, 3].includes(wgNamespaceNumber)) {
			$anchors = $anchors.add($pNamespaces.find('a'));
		}
		const $contribsTools = $('.mw-special-Contributions, .mw-special-DeletedContributions').find('#mw-content-subtitle');
		if ($contribsTools.length && !$content.find($contribsTools).length) {
			$anchors = $anchors.add($contribsTools.find('a'));
		}

		// Find user links
		/** @type {LinkObject} */
		const ret = {
			userLinks: new Map(),
			users: new Set(),
			ips: new Set(),
			temps: new Set(),
		};
		const rExcludedClasses = /(^|\s)(twg?-rollback-\S+|autocomment|cd-commentLink-\S+)($|\s)/;
		const rTrailingGlobal = /@global$/;
		const rInvalidUsernameChars = /[/@#<>[\]|{}:]|^(\d{1,3}\.){3}\d{1,3}$/;

		$anchors.each((_, a) => {
			// Ignore some anchors
			const href = a.href;
			const pr = a.parentElement;
			if (
				!href ||
				(a.getAttribute('href') || '')[0] === '#' ||
				a.role === 'button' ||
				// Skip processed links unless on RCW
				// On RCW, such links need to be re-processed for them to be marked up properly
				(!isRCW && a.classList.contains('mbl-userlink')) ||
				a.classList.contains('ext-discussiontools-init-timestamplink') ||
				(pr && rExcludedClasses.test(pr.className)) ||
				(mw.util.getParamValue('action', href) && !mw.util.getParamValue('redlink', href)) ||
				mw.util.getParamValue('diff', href) ||
				mw.util.getParamValue('oldid', href)
			) {
				return;
			}

			// Get the associated pagetitle
			let /** @type {?RegExpExecArray} */ m,
				/** @type {string} */ pagetitle;
			if ((m = this.regex.article.exec(href))) {
				pagetitle = m[1];
			} else if ((m = this.regex.script.exec(href))) {
				pagetitle = m[1];
			} else {
				return;
			}
			try {
				pagetitle = decodeURIComponent(pagetitle).replace(/ /g, '_');
			} catch (_) {
				return;
			}

			// Extract a username from the pagetitle
			let tar, username;
			if (this.regex.special.test(pagetitle) && (tar = mw.util.getParamValue('target', href))) {
				// Currently, on Special:CentralAuth, the &target= query parameter overrides the subpage.
				// If present, use its value instead of any subpage name. For example:
				// "Special:CentralAuth/Foo?target=Bar" displays CentralAuth for User:Bar, not User:Foo.
				username = tar;
			} else if ((m = this.regex.user.exec(pagetitle))) {
				// If the condition above isn't met, just parse out a username from the pagetitle
				username = m[1];
			} else {
				return;
			}
			username = username.replace(/_/g, ' ').replace(rTrailingGlobal, '').trim();
			let /** @type {keyof Omit<LinkObject, 'userLinks'>} */ key;
			if (mw.util.isIPAddress(username, true)) {
				username = mw.util.sanitizeIP(username) || username; // The right operand is never reached
				key = 'ips';
			} else if (mw.util.isTemporaryUser(username)) {
				key = 'temps';
			} else if (rInvalidUsernameChars.test(username)) {
				// Ensure the username doesn't contain characters that can't be used for usernames (otherwise, the block status query may fail)
				console.log('MarkBLocked: Unprocessable username: ' + username);
				return;
			} else {
				// Destructure by code point so that a surrogate pair isn't split
				const [first] = username;
				username = mw.Title.phpCharToUpper(first) + username.slice(first.length);
				key = 'users';
			}
			ret[key].add(username);

			a.classList.add('mbl-userlink');
			if (!ret.userLinks.has(username)) {
				ret.userLinks.set(username, []);
			}
			/** @type {HTMLAnchorElement[]} */ (ret.userLinks.get(username)).push(a);
		});

		return ret;
	}

	/**
	 * Marks up registered users and individual IPs that are locally or globally blocked, in bulk.
	 * This method does not handle indirect range blocks.
	 *
	 * @param {'local' | 'global'} domain
	 * @param {UserLinks} userLinks The object containing user link references to be marked.
	 * @param {string[]} usersArr A list of usernames or IPs to process.
	 * @returns {Promise<Set<string>|false|null>} A set of usernames/IPs whose links were marked,
	 * `false` if the operation failed, or `null` if the operation was aborted.
	 * @private
	 * @requires mediawiki.api
	 */
	async bulkMarkupBlocks(domain, userLinks, usersArr) {
		if (!usersArr.length) {
			return new Set();
		}
		usersArr = usersArr.slice();

		let request;
		switch (domain) {
			case 'local':
				request = this.bulkMarkupBlocksLocal.bind(this);
				break;
			case 'global':
				request = this.bulkMarkupBlocksGlobal.bind(this);
				break;
			default:
				throw new Error('Invalid domain: ' + domain);
		}

		const /** @type {JQuery.Promise<Set<string>|false|null>[]} */ deferreds = [];
		while (usersArr.length) {
			deferreds.push(request(userLinks, usersArr.splice(0, this.apilimit.local)));
		}

		const args = await Promise.all(deferreds);
		const /** @type {Set<string>} */ ret = new Set();

		for (let i = 0; i < args.length; i++) {
			const marked = args[i];
			if (!marked) {
				return marked;
			}
			for (const user of marked) {
				ret.add(user);
			}
		}

		return ret;
	}

	/**
	 * @param {UserLinks} userLinks
	 * @param {string[]} users
	 * @param {boolean} [isRetry]
	 * @returns {JQuery.Promise<Set<string>|false|null>} A set of marked users' names, `false` if the operation
	 * failed, or `null` if the operation was aborted.
	 * @private
	 */
	bulkMarkupBlocksLocal(userLinks, users, isRetry = false) {
		return MarkBLocked.api.post({ // This MUST be a POST request because the parameters can exceed the word count limit of URI
			list: 'blocks',
			bklimit: 'max',
			bkusers: users.join('|'),
			bkprop: 'user|by|timestamp|expiry|reason|flags|restrictions',
			errorformat: 'raw',
		}, nonwritePost()).then(/** @param {ApiResponse} res */ (res) => {
			const /** @type {Set<string>} */ ret = new Set();
			const blocks = (res && res.query && res.query.blocks) || [];

			for (const { user, by, timestamp, expiry, reason, partial, restrictions, deferred } of blocks) {
				const markerData = this.linkMarker.createMarkerData({
					domain: 'local',
					by,
					expiry,
					timestamp,
					reason,
					restrictions: LinkMarker.normalizeRestrictions(partial, restrictions),
					range: undefined,
					deferred: !!deferred,
				});

				const markedUser = LinkMarker.applyMarkup(userLinks, user, markerData);
				if (markedUser) {
					ret.add(markedUser);
				}
			}

			return ret;
		}).catch(/** @param {Record<string, any>} err */ (_, err) => {
			if (err.exception === 'abort') {
				return null;
			}

			// Check whether we've unexpectedly encountered unparsable usernames
			/** @type {{ code: string; params: { plaintext: string; }[]; }[]=} */
			const errors = err.errors;
			if (!isRetry && errors) {
				/** @type {Set<string>} */
				const badusers = new Set();

				// Collect unparsable usernames
				for (let i = 0; i < errors.length; i++) {
					const { code, params } = errors[i];
					if (code === 'baduser') {
						// Each error contains at most one actual bad username
						const baduser = params.find((p) => p.plaintext !== 'bkusers');
						if (baduser && baduser.plaintext) {
							badusers.add(baduser.plaintext);
						}
					}
				}

				// Remove the unparsable usernames and retry, or fall through
				// TODO: Cache the unparsable usernames?
				if (badusers.size) {
					const filtered = users.filter((u) => !badusers.has(u));
					if (filtered.length) {
						console.warn('Retrying query without unparsable username(s):', [...badusers]);
						return this.bulkMarkupBlocksLocal(userLinks, filtered, true);
					}
				}
			}

			console.error(err);
			return false;
		});
	}

	/**
	 * @param {UserLinks} userLinks
	 * @param {string[]} users
	 * @returns {JQuery.Promise<Set<string>|false|null>} A set of marked users' names, `false` if the operation
	 * failed, or `null` if the operation was aborted.
	 * @private
	 */
	bulkMarkupBlocksGlobal(userLinks, users) {
		return MarkBLocked.api.post({
			list: 'globalblocks',
			bgtargets: users.join('|'),
			bgprop: 'target|by|timestamp|expiry|reason|localstatus',
			bglimit: 'max',
		}, nonwritePost()).then(/** @param {ApiResponse} res */ (res) => {
			const /** @type {Set<string>} */ ret = new Set();
			const globalblocks = (res && res.query && res.query.globalblocks) || [];

			for (const { target, by, timestamp, expiry, reason, localstatus } of globalblocks) {
				// Skip global blocks that are locally disabled on this wiki
				if (localstatus === 'disabled') {
					continue;
				}

				const markerData = this.linkMarker.createMarkerData({
					domain: 'global',
					by,
					expiry,
					timestamp,
					reason,
					restrictions: undefined,
					range: undefined,
				});

				const markedUser = LinkMarker.applyMarkup(userLinks, target, markerData);
				if (markedUser) {
					ret.add(markedUser);
				}
			}

			return ret;
		}).catch(/** @param {Record<string, any>} err */ (_, err) => {
			if (err.exception === 'abort') {
				return null;
			} else {
				console.error(err);
				return false;
			}
		});
	}

	/**
	 * @param {UserLinks} userLinks
	 * @param {string[]} usersArr
	 * @returns {Promise<Set<string>|false|null>} A set of marked users' names, `false` if the operation
	 * failed, or `null` if the operation was aborted.
	 * @private
	 */
	async bulkMarkupGlobalLocks(userLinks, usersArr) {
		if (!usersArr.length) {
			return new Set();
		}
		usersArr = usersArr.slice();

		const /** @type {ReturnType<MarkBLocked['getGlobalLockMap']>[]} */ lockMapPromises = [];
		while (usersArr.length) {
			lockMapPromises.push(this.getGlobalLockMap(usersArr.splice(0, this.apilimit.local)));
		}

		const lockMapArr = await Promise.all(lockMapPromises);
		if (lockMapArr.includes(null)) {
			return null; // Aborted
		}
		if (lockMapArr.every((map) => map === false)) {
			return false; // All requests failed
		}
		const lockMap = /** @type {Record<string, ?number>} */ (Object.create(null));
		for (const map of lockMapArr) {
			if (map) { // Skip failed requests and process the rest
				Object.assign(lockMap, map);
			}
		}
		if ($.isEmptyObject(lockMap)) {
			return new Set();
		}

		const logidSet = /** @type {Set<number>} */ (new Set());
		for (const logid of Object.values(lockMap)) {
			if (logid !== null) {
				logidSet.add(logid);
			}
		}
		const logids = Array.from(logidSet);
		const /** @type {ReturnType<MarkBLocked['getGlobalLockDetails']>[]} */ logDetailsPromises = [];
		while (logids.length) {
			logDetailsPromises.push(this.getGlobalLockDetails(logids.splice(0, this.apilimit.meta)));
		}

		const logDetailsMapArr = await Promise.all(logDetailsPromises);
		if (logDetailsMapArr.includes(null)) {
			return null; // Aborted
		}
		// Locks whose details failed to be retrieved fall back to the "details unavailable" tooltip below
		const logDetailsMap = /** @type {Record<number, ApiResponseQueryListLogevents>} */ (Object.create(null));
		for (const map of logDetailsMapArr) {
			if (map) {
				Object.assign(logDetailsMap, map);
			}
		}

		const ret = /** @type {Set<string>} */ (new Set());
		for (const [username, logid] of Object.entries(lockMap)) {
			const log = (logid !== null && logDetailsMap[logid]) || null;
			let markedUser;

			if (log === null) {
				const markerData = {
					className: 'mbl-globally-locked',
					html: this.msg('tooltip-global-locked-nodetails').escaped(),
					timestamp: null,
				};
				markedUser = LinkMarker.applyMarkup(userLinks, username, markerData);
			} else {
				// `user` and `comment` may be missing if hidden from the client
				const { user, comment, timestamp } = log;

				const by = user !== undefined ? user : null;
				const reason = comment !== undefined ? comment : null;

				const markerData = this.linkMarker.createMarkerData({
					domain: 'global',
					by,
					expiry: null,
					timestamp,
					reason,
					restrictions: undefined,
					range: undefined,
				});
				markedUser = LinkMarker.applyMarkup(userLinks, username, markerData);
			}

			if (markedUser) {
				ret.add(markedUser);
			}
		}

		return ret;
	}

	/**
	 * @param {string[]} users
	 * @returns {JQuery.Promise<Record<string, ?number>|false|null>} Mapping from locked users' names to
	 * their corresponding central wiki log IDs, `false` if the operation failed, or `null` if the operation
	 * was aborted.
	 * @private
	 */
	getGlobalLockMap(users) {
		return MarkBLocked.api.post({
			list: 'globalusers',
			gususers: users.join('|'),
			gusprop: 'locked',
		}, nonwritePost()).then(/** @param {ApiResponse} res */ (res) => {
			const /** @type {Record<string, ?number>} */ ret = Object.create(null);
			const globalusers = (res && res.query && res.query.globalusers) || [];

			for (const { name, invalid, locked, locklogid } of globalusers) {
				if (invalid) {
					console.error('Invalid username:' + name);
					continue;
				}
				if (!locked) {
					continue;
				}
				ret[name] = locklogid || null;
			}

			return ret;
		}).catch(/** @param {Record<string, any>} err */ (_, err) => {
			if (err.exception === 'abort') {
				return null;
			} else {
				console.error(err);
				return false;
			}
		});
	}

	/**
	 * @param {number[]} logids
	 * @returns {JQuery.Promise<Record<number, ApiResponseQueryListLogevents>|false|null>} Mapping from
	 * lock logids to their corresponding log details, `false` if the operation failed, or
	 * `null` if the operation was aborted.
	 * @private
	 */
	getGlobalLockDetails(logids) {
		return MarkBLocked.metaApi.post({
			list: 'logevents',
			leids: logids.join('|'),
			leaction: 'globalauth/setstatus',
			leprop: 'ids|user|timestamp|comment|details',
			lelimit: 'max',
		}, nonwritePost()).then(/** @param {ApiResponse} res */ (res) => {
			const ret = /** @type {Record<number, ApiResponseQueryListLogevents>} */ (Object.create(null));
			const logevents = (res && res.query && res.query.logevents) || [];

			for (const log of logevents) {
				if (!log.params) {
					// `actionhidden: true` and the client isn't allowed to see the log
					continue;
				}

				const isLockLog = log.params.added
					? log.params.added.includes('locked')
					: log.params['0'] === 'locked';
				if (!isLockLog) {
					// Not a global lock log (unexpected because ApiQueryGlobalUsers already ensures this)
					console.error('Unexpected log entry', log);
					continue;
				}

				ret[log.logid] = log;
			}

			return ret;
		}).catch(/** @param {Record<string, any>} err */ (_, err) => {
			if (err.exception === 'abort') {
				return null;
			} else {
				console.error(err);
				return false;
			}
		});
	}

	/**
	 * @typedef {object} BatchObject
	 * @property {string} username
	 * @property {Record<string, any>} params
	 * @property {(res?: ApiResponse) => void} callback
	 */
	/**
	 * Sends batched API requests.
	 *
	 * When additional markup features are enabled, MarkBLocked may need to send a large number
	 * of API requests. Sending too many at once can trigger a `net::ERR_INSUFFICIENT_RESOURCES` error.
	 * This private method mitigates that by dividing requests into batches of 500, processing each
	 * batch sequentially after the previous one has resolved.
	 *
	 * @param {BatchObject[]} batchArray An array of request batches to be processed.
	 * @returns {JQuery.Promise<void>} A promise that resolves when all batches have been processed.
	 * @private
	 * @requires mediawiki.api
	 */
	batchRequest(batchArray) {
		// Unflatten the array of objects to an array of arrays of objects
		const unflattened = batchArray.reduce(/** @param {BatchObject[][]} acc */ (acc, obj) => {
			const len = acc.length - 1;
			if (Array.isArray(acc[len]) && acc[len].length < 500) {
				acc[len].push(obj);
			} else {
				acc[len + 1] = [obj];
			}
			return acc;
		}, [[]]);

		let aborted = false;
		/**
		 * Send an API request.
		 * @param {BatchObject} batchObj
		 * @returns {JQuery.Promise<void>}
		 */
		const req = (batchObj) => {
			return MarkBLocked.api.get(batchObj.params, { timeout: 60 * 1000 })
				.then(batchObj.callback)
				.catch(/** @param {Record<string, any>} err */ (_, err) => {
					if (err.exception === 'abort') {
						aborted = true;
					} else {
						console.error(batchObj.username, err);
					}
				});
		};

		return (
			/**
			 * @param {number} index
			 * @returns {JQuery.Promise<void>}
			 */
			function batch(index) {
				return $.when(...unflattened[index].map(req)).then((...args) => {
					console.log('MarkBLocked batch count: ' + args.length);

					if (!aborted && unflattened[++index]) {
						const deferred = $.Deferred();

						// Throttle the next batch to avoid rate limiting (e.g., HTTP 429)
						console.log('Next batch scheduled in 10 seconds...');
						const batchTimeout = setTimeout(() => {
							MarkBLocked.abortHook.remove(hookHandler);
							deferred.resolve(batch(index));
						}, 10000);

						// If aborted before the timeout completes, cancel the delay and resolve early
						const hookHandler = () => {
							console.log('Batch aborted: request sequence cancelled');
							clearTimeout(batchTimeout);
							MarkBLocked.abortHook.remove(hookHandler);
							deferred.resolve();
						};
						MarkBLocked.abortHook.add(hookHandler);

						return deferred.promise();
					}

					// No more batches or processing was aborted; resolve to complete the chain
					return $.Deferred().resolve().promise();
				});
			}
		)(0);
	}
}
MarkBLocked.DEFAULT_OPTION_KEY = 'userjs-markblocked-config';
MarkBLocked.STORAGE_KEY_PREFIX = 'MarkBLocked-';
/**
 * @type {ReadonlySet<string>}
 */
MarkBLocked.USED_PERMISSIONS = new Set([
	'apihighlimits',
	'checkuser-temporary-account',
]);
/**
 * @type {mw.Api}
 */
MarkBLocked.api = Object.create(null);
/**
 * @type {mw.Api}
 */
MarkBLocked.metaApi = Object.create(null);
MarkBLocked.abortHook = mw.hook('userjs.markblocked.aborted');

class I18n {

	/**
	 * @param {ConstructorConfig} cfg
	 * @param {ReadonlyArray<string>} actionRestrictions
	 * @return {JQuery.Promise<void>}
	 */
	static init(cfg, actionRestrictions) {
		I18n.reused.push(
			// Messages used here:
			// - ipb-action-create
			// - ipb-action-move
			// - ipb-action-thanks
			// - ipb-action-upload
			// @ts-expect-error r is inferred as a string
			...actionRestrictions.map((r) => `ipb-action-${r}`)
		);

		if (cfg.i18n && $.isPlainObject(cfg.i18n)) {
			Object.assign(I18n.i18n, cfg.i18n);
		}

		if (cfg.lang !== undefined) {
			cfg.lang = String(cfg.lang);
		}
		if (cfg.lang) {
			if (cfg.lang in I18n.i18n) {
				I18n.lang = cfg.lang;
			} else {
				console.error(`MarkBLocked does not have "${cfg.lang}" language support for its interface.`);
			}
		}

		const lang = I18n.lang;
		const prefix = MarkBLocked.STORAGE_KEY_PREFIX;
		const cacheKeys = {
			messages: prefix + 'messages-' + lang,
			namespaces_noncontentlang: prefix + 'namespaces_noncontentlang',
		};

		const map = I18n.map;
		map.set(I18n.i18n[I18n.lang]);

		/** @type {Record<string, string>|false|null} */
		const cachedMessages = mw.storage.getObject(cacheKeys.messages);
		if (cachedMessages && $.isPlainObject(cachedMessages)) {
			map.set(cachedMessages);
		}

		const formattedNamespaces = I18n.formattedNamespaces;
		if (mw.config.get('wgContentLanguage') === lang) {
			Object.assign(formattedNamespaces, mw.config.get('wgFormattedNamespaces'));
		}
		if ($.isEmptyObject(formattedNamespaces)) {
			/** @type {Record<string, string>|false|null} */
			const cachedNamespaces = mw.storage.getObject(cacheKeys.namespaces_noncontentlang);
			if (cachedNamespaces && $.isPlainObject(cachedNamespaces)) {
				Object.assign(formattedNamespaces, cachedNamespaces);
			}
		}

		const canUseExportedMsg = mw.config.get('wgUserLanguage') === lang;
		const missingMsg = /** @type {string[]} */ ([]);

		for (const msgKey of I18n.reused) {
			let set = false;
			let msg = map.get(msgKey);
			if (msg === null && canUseExportedMsg) {
				msg = mw.messages.get(msgKey);
				set = true;
			}
			if (msg === null) {
				missingMsg.push(msgKey);
			} else if (set) {
				map.set(msgKey, msg);
			}
		}

		if (!missingMsg.length && !$.isEmptyObject(formattedNamespaces)) {
			return $.Deferred().resolve().promise();
		}

		const params = Object.create(null);

		if (missingMsg.length) {
			params.meta = ['allmessages'];
			params.ammessages = I18n.reused.join('|');
			params.amlang = lang;
		}

		if ($.isEmptyObject(formattedNamespaces)) {
			params.meta = params.meta || [];
			params.meta.push('siteinfo');
			params.siprop = 'namespaces';
		}

		return MarkBLocked.api.get(params).then(/** @param {ApiResponse} res */ (res, jqXHR) => {
			const allmessages = res && res.query && res.query.allmessages;
			const namespaces = res && res.query && res.query.namespaces;

			const missing = /** @type {string[]} */ ([]);
			if (allmessages) {
				for (const { name, content } of allmessages) {
					if (content !== undefined) {
						map.set(name, content);
					}
				}

				const ignore = new Set([
					// BC: Introduced in MW 1.47
					'logentry-partialblock-block-createpage-ns',
				]);
				const data = map.get(I18n.reused);
				for (const [key, value] of Object.entries(data)) {
					if (typeof value !== 'string' && !ignore.has(key)) {
						missing.push(key);
					}
				}

				if (!missing.length) {
					mw.storage.setObject(cacheKeys.messages, data, daysInSeconds(3));
				}
			}

			if (namespaces) {
				const nsMap = /** @type {Record<string, string>} */ (Object.create(null));
				for (const { id, name, canonical } of Object.values(namespaces)) {
					nsMap[id] = canonical !== undefined ? canonical : name;
				}
				Object.assign(formattedNamespaces, nsMap);
				mw.storage.setObject(cacheKeys.namespaces_noncontentlang, nsMap, daysInSeconds(7));
			}

			/** @type {?[string, string]} */
			let errorInfo = null;
			if (missing.length) {
				errorInfo = [
					'messagesmissing',
					'Could not retrieve messages: ' + missing.join(', '),
				];
			} else if ($.isEmptyObject(formattedNamespaces)) {
				errorInfo = [
					'namespaceinfomissing',
					'Could not retrieve namespace information',
				];
			}
			if (errorInfo !== null) {
				const [code, info] = errorInfo;
				return $.Deferred().reject(code, info, res, jqXHR).promise();
			}
		});
	}

	static getLanguageCode() {
		return I18n.lang;
	}

	/**
	 * @param {keyof(MediaWikiMessages &  Messages)} key
	 * @param  {...(string|undefined)} parameters
	 * @returns {mw.Message}
	 */
	static newFromKey(key, ...parameters) {
		if (!I18n.map.exists(key)) {
			throw new Error(`Message not found: ${key}`);
		}
		return new mw.Message(I18n.map, key, parameters);
	}

	/**
	 * Gets a jQuery object containing the given interface message preceded by an exclamation mark.
	 *
	 * @param {keyof Messages} key
	 * @param {boolean} [omit] Whether to omit the exclamation mark (default: `false`)
	 * @returns {JQuery<HTMLSpanElement>}
	 */
	static exclaim(key, omit = false) {
		return $('<span>').append(
			// .mblc-exclamation has a width; hence the tag itself should always be added
			$('<b>').addClass('mblc-exclamation').text(omit ? '' : '!'),
			document.createTextNode(I18n.newFromKey(key).text())
		);
	}

	/**
	 * Takes a list of strings and builds a locale-friendly comma-separated list, using the local
	 * comma-separator message. The last two strings are chained with an "and".
	 *
	 * This method is adapted from `Language::listToText` in MediaWiki-core.
	 *
	 * @param {string[]} list
	 * @return {string}
	 */
	static listToText(list) {
		const itemCount = list.length;
		if (!itemCount) {
			return '';
		}
		list = list.slice();
		let text = /** @type {string} */ (list.pop());
		if (itemCount > 1) {
			const and = I18n.newFromKey('and').text();
			const space = I18n.newFromKey('word-separator').text();
			let comma = '';
			if (itemCount > 2) {
				comma = I18n.newFromKey('comma-separator').text();
			}
			text = list.join(comma) + and + space + text;
		}
		return text;
	}

	/**
	 * Converts namespace IDs to their display names.
	 *
	 * @param {number[]} namespaces
	 * @returns {string[]}
	 * @throws {Error} If the name of any namespace is unavailable.
	 */
	static formatNamespaces(namespaces) {
		return namespaces.map((ns) => {
			if (ns === 0) {
				return I18n.newFromKey('blanknamespace').plain();
			}
			const name = I18n.formattedNamespaces[ns];
			if (name === undefined) {
				throw new Error(`Namespace name not found: ${ns}`);
			}
			return name;
		});
	}
}
I18n.lang = 'en';
I18n.map = new mw.Map();
/**
 * @type {Record<string, string>}
 */
I18n.formattedNamespaces = Object.create(null);
/**
 * The keys of MediaWiki messages reused for MarkBLocked.
 *
 * @type {Array<keyof MediaWikiMessages>}
 */
I18n.reused = [
	'and',
	'word-separator',
	'comma-separator',
	'blanknamespace',
	'logentry-partialblock-block-page',
	'logentry-partialblock-block-ns',
	'logentry-partialblock-block-action',
	'logentry-partialblock-block-createpage-ns',
];
/**
 * @type {Record<string, Messages>}
 */
I18n.i18n = {
	en: {
		'config-label-heading': 'MarkBLocked configurations',
		'config-label-fsgeneral': 'General settings',
		'config-label-genportlet': 'Generate a portlet link to the config page',
		'config-label-fsmarkup': 'Markup settings',
		'config-help-resources': 'Features with an exclamation mark may consume server resources.',
		'config-label-rangeblocks': 'Mark IPs that fall within locally blocked IP ranges',
		'config-label-g_locks': 'Mark globally locked users',
		'config-label-g_blocks': 'Mark globally blocked users and IPs',
		'config-label-g_rangeblocks': 'Mark IPs that fall within globally blocked IP ranges',
		'config-help-g_rangeblocks': 'This option can be configured only when markup for global blocks is enabled.',
		'config-label-save': 'Save settings',
		'config-label-saving': 'Saving settings...',
		'config-notify-notloaded': 'Failed to load the interface.',
		'config-notify-savedone': 'Settings have been saved successfully.',
		'config-notify-savefailed': 'Failed to save the settings. ',
		'portlet-text': 'MBL config',
		'portlet-title': 'Open [[Special:MarkBLockedConfig]]',
		'toggle-title-enabled': 'MarkBLocked is enabled. Click to disable it temporarily.',
		'toggle-title-disabled': 'MarkBLocked is temporarily disabled. Click to enable it again.',
		'toggle-notify-enabled': 'Enabled MarkBLocked.',
		'toggle-notify-disabled': 'Temporarily disabled MarkBLocked.',
		'tooltip-expiry-indefinite': 'indefinite',
		'tooltip-expiry-temporary': 'until $1',
		'tooltip-timeago': '$1 ago',
		'tooltip-timeago-now': 'just now',
		'tooltip-duration-pair': '$1 $2',
		'tooltip-duration-years': '$1 {{PLURAL:$1|year|years}}',
		'tooltip-duration-months': '$1 {{PLURAL:$1|month|months}}',
		'tooltip-duration-days': '$1 {{PLURAL:$1|day|days}}',
		'tooltip-duration-hours': '$1 {{PLURAL:$1|hour|hours}}',
		'tooltip-duration-minutes': '$1 {{PLURAL:$1|minute|minutes}}',
		'tooltip-duration-seconds': '$1 {{PLURAL:$1|second|seconds}}',
		'tooltip-usernamehidden': '(username hidden)',
		'tooltip-reasonhidden': '(reason hidden)',
		'tooltip-nonediting-actions': 'specified non-editing actions',
		'tooltip-restrictions-unknown': 'specific pages, namespaces, or actions',
		'tooltip-local-direct-blocked-sitewide': 'Blocked ($2) by $1 ($3)$4',
		'tooltip-local-direct-blocked-partial': 'Partially blocked ($2) from $5 by $1 ($3)$4',
		'tooltip-local-range-blocked-sitewide': 'Blocked ($2) in range $6 by $1 ($3)$4',
		'tooltip-local-range-blocked-partial': 'Partially blocked ($2) in range $6 from $5 by $1 ($3)$4',
		'tooltip-local-direct-blocked-deferred-sitewide': 'Deferred-blocked ($2) by $1 ($3)$4',
		'tooltip-local-direct-blocked-deferred-partial': 'Deferred-blocked (partial, $2) from $5 by $1 ($3)$4',
		'tooltip-local-range-blocked-deferred-sitewide': 'Deferred-blocked ($2) in range $6 by $1 ($3)$4',
		'tooltip-local-range-blocked-deferred-partial': 'Deferred-blocked (partial, $2) in range $6 from $5 by $1 ($3)$4',
		'tooltip-global-direct-blocked': 'Globally blocked ($2) by $1 ($3)$4',
		'tooltip-global-range-blocked': 'Globally blocked ($2) in range $6 by $1 ($3)$4',
		'tooltip-global-locked': 'Globally locked by $1 ($3)$4',
		'tooltip-global-locked-nodetails': 'Globally locked (details unavailable)',
	},
	ja: {
		'config-label-heading': 'MarkBLockedの設定',
		'config-label-fsgeneral': '一般設定',
		'config-label-genportlet': '設定ページへのポートレットリンクを生成',
		'config-label-fsmarkup': 'マークアップ設定',
		'config-help-resources': '感嘆符の付いた機能はサーバーリソースを消費します。',
		'config-label-rangeblocks': 'ブロックされたIPレンジに含まれるIPをマークアップ',
		'config-label-g_locks': 'グローバルロックされた利用者をマークアップ',
		'config-label-g_blocks': 'グローバルブロックされた利用者およびIPをマークアップ',
		'config-label-g_rangeblocks': 'グローバルブロックされたIPレンジに含まれるIPをマークアップ',
		'config-help-g_rangeblocks': 'この設定はグローバルブロックのマークアップが有効化されている場合のみ変更可能です。',
		'config-label-save': '設定を保存',
		'config-label-saving': '設定を保存中...',
		'config-notify-notloaded': 'インターフェースの読み込みに失敗しました。',
		'config-notify-savedone': '設定の保存に成功しました。',
		'config-notify-savefailed': '設定の保存に失敗しました。',
		'portlet-text': 'MarkBLockedの設定',
		'portlet-title': '[[特別:MarkBLockedConfig]]を開く',
		'toggle-title-enabled': 'MarkBLockedが有効化されています。クリックすると一時的に無効化します。',
		'toggle-title-disabled': 'MarkBLockedが一時的に無効化されています。クリックすると再有効化します。',
		'toggle-notify-enabled': 'MarkBLockedを有効化しました。',
		'toggle-notify-disabled': 'MarkBLockedを一時的に無効化しました。',
		'tooltip-expiry-indefinite': '無期限',
		'tooltip-expiry-temporary': '$1まで',
		'tooltip-timeago': '$1前',
		'tooltip-timeago-now': 'たった今',
		'tooltip-duration-pair': '$1$2',
		'tooltip-duration-years': '$1年',
		'tooltip-duration-months': '$1か月',
		'tooltip-duration-days': '$1日',
		'tooltip-duration-hours': '$1時間',
		'tooltip-duration-minutes': '$1分',
		'tooltip-duration-seconds': '$1秒',
		'tooltip-usernamehidden': '(利用者名は除去されています)',
		'tooltip-reasonhidden': '(理由は除去されています)',
		'tooltip-nonediting-actions': '特定の非編集操作',
		'tooltip-restrictions-unknown': '特定のページ、名前空間、または操作',
		'tooltip-local-direct-blocked-sitewide': 'ブロック ($2); 対処者: $1 ($3)$4',
		'tooltip-local-direct-blocked-partial': '部分ブロック ($2; $5); 対処者: $1 ($3)$4',
		'tooltip-local-range-blocked-sitewide': 'ブロック ($2); レンジ: $6; 対処者: $1 ($3)$4',
		'tooltip-local-range-blocked-partial': '部分ブロック ($2; $5); レンジ: $6; 対処者: $1 ($3)$4',
		'tooltip-local-direct-blocked-deferred-sitewide': '遅延ブロック ($2); 対処者: $1 ($3)$4',
		'tooltip-local-direct-blocked-deferred-partial': '遅延部分ブロック ($2; $5); 対処者: $1 ($3)$4',
		'tooltip-local-range-blocked-deferred-sitewide': '遅延ブロック ($2); レンジ: $6; 対処者: $1 ($3)$4',
		'tooltip-local-range-blocked-deferred-partial': '遅延部分ブロック ($2; $5); レンジ: $6; 対処者: $1 ($3)$4',
		'tooltip-global-direct-blocked': 'グローバルブロック ($2); 対処者: $1 ($3)$4',
		'tooltip-global-range-blocked': 'グローバルブロック ($2); レンジ: $6; 対処者: $1 ($3)$4',
		'tooltip-global-locked': 'グローバルロック; 対処者: $1 ($3)$4',
		'tooltip-global-locked-nodetails': 'グローバルロック (詳細不明)',
	},
};

class LinkMarker {

	/**
	 * Initializes a single delegated tooltip widget for all marked user links.
	 *
	 * The widget is a subclass of `$.ui.tooltip` registered under its own name, so that its instance
	 * does not collide with any `.tooltip()` instance that other scripts may create on `<body>`.
	 *
	 * @returns {void}
	 * @requires jquery.ui
	 */
	static initTooltip() {
		const baseClose = $.ui.tooltip.prototype.close;
		$.widget('mbl.mblTooltip', $.ui.tooltip, {
			/**
			 * Delays closing a tooltip on `mouseleave`, and cancels it if the pointer has moved
			 * onto the tooltip or back onto the link by then.
			 *
			 * @param {JQuery.TriggeredEvent} [event]
			 * @this {any}
			 */
			close(event) {
				const link = event && event.type === 'mouseleave' && event.currentTarget;
				if (!(link instanceof HTMLElement)) {
					return baseClose.call(this, event);
				}
				// Create a new event because the properties of the original one may change after dispatch
				const closeEvent = $.Event('mouseleave', { currentTarget: link });

				setTimeout(() => {
					if (link.matches(':hover')) {
						return; // Back on the link; its `mouseleave` handler is still bound
					}
					const hoveredTooltip = document.querySelector('.mbl-tooltip:hover');
					if (hoveredTooltip) {
						$(hoveredTooltip).one('mouseleave', () => this.close(closeEvent));
						return;
					}
					baseClose.call(this, closeEvent);
				}, LinkMarker.TOOLTIP_CLOSE_DELAY);
			},
		});

		/** @type {JQuery & { mblTooltip(options: JQueryUI.TooltipOptions): JQuery }} */
		($(document.body)).mblTooltip({
			tooltipClass: 'mbl-tooltip',
			items: '.mbl-has-tooltip',
			content: /** @this {HTMLAnchorElement} */ function () {
				const entries = LinkMarker.getTooltipEntries(this);
				if (entries.length) {
					return $('<ul>').append(
						// The HTML is built by `wikilinksToHtml` from escaped text
						entries.map(({ html }) => $('<li>').html(html))
					);
				}
			},
			position: {
				my: 'left bottom',
				at: 'left top',
			},
		});
	}

	constructor() {
		/**
		 * @type {DateFormatters}
		 * @readonly
		 * @private
		 */
		this.dateFormatters = LinkMarker.createDateFormatters();
	}

	/**
	 * Creates formatters for timestamps in the given language and the user's preferred time zone.
	 *
	 * @returns {DateFormatters}
	 * @private
	 */
	static createDateFormatters() {
		const lang = I18n.getLanguageCode();
		/** @type {string | undefined} */
		let locale = lang;
		try {
			Intl.DateTimeFormat.supportedLocalesOf(lang);
		} catch (_) {
			locale = undefined; // Malformed language tag; use the browser's default locale
		}

		const options = /** @type {Intl.DateTimeFormatOptions} */ ({
			year: 'numeric',
			month: 'short',
			day: 'numeric',
			hour: '2-digit',
			minute: '2-digit',
			hourCycle: 'h23', // `hour12: false` may render midnight as "24:00"
		});

		// The "timecorrection" user option is one of:
		// "ZoneInfo|<offset>|<tz name>", "Offset|<offset>", or "System|<offset>", where <offset> is in minutes
		const [type, offsetStr, tzName] = String(mw.user.options.get('timecorrection') || '').split('|');
		let offset = parseInt(offsetStr);
		if (Number.isNaN(offset)) {
			offset = 0;
		}

		/** @type {?DateFormatters['absolute']} */
		let absolute = null;
		if (type === 'ZoneInfo' && tzName) {
			try {
				// Let Intl handle the time zone, including DST
				const formatter = new Intl.DateTimeFormat(locale, Object.assign({ timeZone: tzName }, options));
				absolute = (date) => formatter.format(date);
			} catch (_) {
				// Unknown time zone name; fall back to the fixed offset below
			}
		}
		if (!absolute) {
			const formatter = new Intl.DateTimeFormat(locale, Object.assign({ timeZone: 'UTC' }, options));
			absolute = (date) => formatter.format(new Date(date.getTime() + offset * 60 * 1000));
		}

		return { absolute };
	}

	/**
	 * @type {typeof I18n.newFromKey}
	 * @private
	 */
	msg(key, ...parameters) {
		return I18n.newFromKey(key, ...parameters);
	}

	/**
	 * @typedef {object} MarkerData
	 * @property {string} className The marker class to apply.
	 * @property {string} html The tooltip line, as safe HTML (see {@link wikilinksToHtml}).
	 * @property {?string} timestamp When the block or lock was placed, used to order tooltip lines.
	 * `null` if unknown.
	 */
	/**
	 * @param {object} data
	 * @param {'local' | 'global'} data.domain
	 * @param {?string} data.by `null` if the username is hidden
	 * @param {?string} data.expiry `null` for global locks
	 * @param {string} data.timestamp
	 * @param {?string} data.reason `null` if the reason is hidden
	 * @param {ApiResponseQueryListBlocksRestrictions} [data.restrictions]
	 * @param {string} [data.range]
	 * @param {boolean} [data.deferred] Whether the block is a deferred block (MW 1.48+)
	 * @returns {MarkerData}
	 */
	createMarkerData({ domain, by, expiry, timestamp, reason, restrictions, range, deferred = false }) {
		let indef;
		if (expiry === null) {
			indef = null;
			expiry = '';
		} else {
			indef = mw.util.isInfinity(expiry);
		}
		const isGlobal = domain === 'global';

		let /** @type {string} */ className;
		let /** @type {keyof Messages} */ tooltipMsg;
		if (indef === null) {
			if (!isGlobal) {
				throw new Error('"expiry" should not be null when the domain is local');
			}
			className = 'mbl-globally-locked';
			tooltipMsg = 'tooltip-global-locked';
		} else if (isGlobal) {
			if (restrictions) {
				throw new Error('"restrictions" should be undefined when the domain is global');
			}
			className = indef ? 'mbl-globally-blocked-indef' : 'mbl-globally-blocked-temp';
			tooltipMsg = range ? 'tooltip-global-range-blocked' : 'tooltip-global-direct-blocked';
		} else if (deferred) {
			className = 'mbl-blocked-deferred';
			if (restrictions) {
				tooltipMsg = range
					? 'tooltip-local-range-blocked-deferred-partial'
					: 'tooltip-local-direct-blocked-deferred-partial';
			} else {
				tooltipMsg = range
					? 'tooltip-local-range-blocked-deferred-sitewide'
					: 'tooltip-local-direct-blocked-deferred-sitewide';
			}
		} else if (restrictions) {
			className = 'mbl-blocked-partial';
			tooltipMsg = range ? 'tooltip-local-range-blocked-partial' : 'tooltip-local-direct-blocked-partial';
		} else {
			className = indef ? 'mbl-blocked-indef' : 'mbl-blocked-temp';
			tooltipMsg = range ? 'tooltip-local-range-blocked-sitewide' : 'tooltip-local-direct-blocked-sitewide';
		}

		// Rendered as a link by `wikilinksToHtml`
		const byText = by !== null ? `[[User:${by}|${by}]]` : this.msg('tooltip-usernamehidden').plain();
		const expiryText = indef === null ? undefined :
			indef
			? this.msg('tooltip-expiry-indefinite').plain()
			: this.msg('tooltip-expiry-temporary', this.formatDate(expiry)).plain();
		// Wikilinks in the reason are kept, to be rendered as links in the tooltip
		const reasonText = reason === null
			? `: ${this.msg('tooltip-reasonhidden').plain()}`
			: reason ? `: ${reason}` : '';
		const since = this.formatRelativeTime(timestamp);
		const restrictionText = restrictions && this.formatRestrictions(restrictions);

		/**
		 * * `$1` - Blocking admin
		 * * `$2` - Expiry
		 * * `$3` - Relative date
		 * * `$4` - Reason (preceded by a colon and a space if non-empty)
		 * * `$5` - Partial block restrictions
		 * * `$6` - Range-block target
		 */
		const tooltip = this.msg(tooltipMsg)
			.params([byText, expiryText, since, reasonText, restrictionText, range])
			.text();

		// Global blocks and locks are placed on the central wiki, so their links point there
		const html = LinkMarker.wikilinksToHtml(tooltip.replace(/\n/g, ' ').trim(), isGlobal);

		return { className, html, timestamp };
	}

	/**
	 * Converts plain text to HTML, rendering `[[wikilinks]]` in it as links.
	 *
	 * All text, including the display text of each link, is HTML-escaped.
	 *
	 * @param {string} text
	 * @param {boolean} isGlobal Whether the links point to the central wiki instead of the local wiki.
	 * @returns {string}
	 * @private
	 */
	static wikilinksToHtml(text, isGlobal) {
		const regex = /\[\[([^[\]|]+)(?:\|([^[\]]*))?\]\]/g;
		let html = '';
		let lastIndex = 0;
		let m;
		while ((m = regex.exec(text))) {
			// A leading colon only prevents categorization and file embedding, as in [[:Category:Foo]]
			const target = m[1].trim().replace(/^:/, '');
			const label = m[2] ? m[2] : target;
			html += mw.html.escape(text.slice(lastIndex, m.index));
			html += mw.html.element('a', { href: LinkMarker.getWikilinkUrl(target, isGlobal) }, label);
			lastIndex = regex.lastIndex;
		}
		html += mw.html.escape(text.slice(lastIndex));
		return html;
	}

	/**
	 * Gets the URL of the target of a wikilink.
	 *
	 * Interwiki prefixes (e.g., `[[m:Foo]]`) are left for the server to resolve.
	 *
	 * @param {string} target The link target, which may include a fragment.
	 * @param {boolean} isGlobal Whether the link points to the central wiki instead of the local wiki.
	 * @returns {string}
	 * @private
	 */
	static getWikilinkUrl(target, isGlobal) {
		if (!isGlobal || isCentralWiki) {
			return mw.util.getUrl(target);
		}
		const hashIndex = target.indexOf('#');
		const title = hashIndex === -1 ? target : target.slice(0, hashIndex);
		let url = 'https://meta.wikimedia.org/wiki/' + mw.util.wikiUrlencode(title);
		if (hashIndex !== -1) {
			url += '#' + mw.util.escapeIdForLink(target.slice(hashIndex + 1));
		}
		return url;
	}

	/**
	 * Formats an ISO 8601 timestamp as an absolute date and time.
	 *
	 * @param {string} timestamp
	 * @returns {string} The formatted date, or the input as-is if it can't be parsed.
	 * @private
	 */
	formatDate(timestamp) {
		const date = new Date(timestamp);
		if (isNaN(date.getTime())) {
			return timestamp;
		}
		return this.dateFormatters.absolute(date);
	}

	/**
	 * Formats an ISO 8601 timestamp as the time elapsed since then, using up to two units
	 * (e.g., "1 year 9 months ago", "3 hours 2 minutes ago").
	 *
	 * @param {string} timestamp
	 * @returns {string} The formatted elapsed time, or the input as-is if it can't be parsed.
	 * @private
	 */
	formatRelativeTime(timestamp) {
		const time = Date.parse(timestamp);
		if (Number.isNaN(time)) {
			return timestamp;
		}

		// Treat future timestamps (e.g., due to clock skew) as "just now"
		const elapsed = Math.max(0, Math.floor((Date.now() - time) / 1000));
		const units = LinkMarker.TIME_UNITS;

		for (let i = 0; i < units.length; i++) {
			const unit = units[i];
			const value = Math.floor(elapsed / unit.seconds);
			if (!value) {
				continue;
			}

			let text = this.msg(unit.msgKey, String(value)).text();
			const next = unit.withNext ? units[i + 1] : undefined;
			if (next) {
				const nextValue = Math.floor((elapsed % unit.seconds) / next.seconds);
				if (nextValue) {
					const nextText = this.msg(next.msgKey, String(nextValue)).text();
					text = this.msg('tooltip-duration-pair', text, nextText).plain();
				}
			}
			return this.msg('tooltip-timeago', text).plain();
		}

		return this.msg('tooltip-timeago-now').plain();
	}

	/**
	 * Normalizes the `restrictions` property of a `list=blocks` response.
	 *
	 * The API returns an empty array instead of an empty object when a partial block has no
	 * restrictions, and restrictions are irrelevant to sitewide blocks.
	 *
	 * @param {boolean} partial
	 * @param {ApiResponseQueryListBlocks['restrictions']} restrictions
	 * @returns {ApiResponseQueryListBlocksRestrictions | undefined} An object for partial blocks,
	 * or `undefined` for sitewide blocks.
	 */
	static normalizeRestrictions(partial, restrictions) {
		if (!partial) {
			return undefined;
		}
		if (Array.isArray(restrictions)) {
			restrictions = Object.create(null);
		}
		return /** @type {ApiResponseQueryListBlocksRestrictions} */ (restrictions);
	}

	/**
	 * Gets the IP range from the target of a block, for use as the `range` parameter of
	 * {@link createMarkerData}.
	 *
	 * @param {string} target The target of a block.
	 * @returns {string | undefined} The prettified CIDR if the target is an IP range, or else `undefined`.
	 */
	static getRangeFromTarget(target) {
		if (!/\/\d+$/.test(target)) {
			return undefined;
		}
		return mw.util.prettifyIP(target) || undefined;
	}

	/**
	 * Converts partial block restrictions to a human-readable string.
	 *
	 * If any message or namespace name required for this is unavailable (e.g., because it failed to load),
	 * a generic description is returned instead.
	 *
	 * @param {ApiResponseQueryListBlocksRestrictions} restrictions
	 * @returns {string}
	 * @private
	 */
	formatRestrictions(restrictions) {
		try {
			return this.formatRestrictionsInDetail(restrictions);
		} catch (err) {
			console.warn('MarkBLocked: Failed to describe partial block restrictions:', err);
			return this.msg('tooltip-restrictions-unknown').plain();
		}
	}

	/**
	 * @param {ApiResponseQueryListBlocksRestrictions} restrictions
	 * @returns {string}
	 * @throws {Error} If any required message or namespace name is unavailable.
	 * @private
	 */
	formatRestrictionsInDetail({ pages, namespaces, actions, createpagenamespaces }) {
		const list = /** @type {string[]} */ ([]);

		if (pages && pages.length) {
			// Rendered as links by `wikilinksToHtml`
			const titles = pages.map((obj) => `[[${obj.title}]]`);
			list.push(
				this.msg('logentry-partialblock-block-page')
					.params([pages.length, I18n.listToText(titles)])
					.text()
			);
		}
		if (namespaces && namespaces.length) {
			const formatted = I18n.formatNamespaces(namespaces);
			list.push(
				this.msg('logentry-partialblock-block-ns')
					.params([formatted.length, I18n.listToText(formatted)])
					.text()
			);
		}
		if (actions && actions.length) {
			// Messages used here:
			// - ipb-action-create
			// - ipb-action-move
			// - ipb-action-thanks
			// - ipb-action-upload
			// @ts-expect-error `action` is inferred as a string
			const formatted = actions.map((action) => this.msg(`ipb-action-${action}`).text());
			list.push(
				this.msg('logentry-partialblock-block-action')
					.params([formatted.length, I18n.listToText(formatted)])
					.text()
			);
		}
		if (createpagenamespaces && createpagenamespaces.length) {
			const formatted = I18n.formatNamespaces(createpagenamespaces);
			list.push(
				this.msg('logentry-partialblock-block-createpage-ns')
					.params([formatted.length, I18n.listToText(formatted)])
					.text()
			);
		}

		return list.length
			? I18n.listToText(list)
			: this.msg('tooltip-nonediting-actions').plain();
	}

	/**
	 * Applies markup to all anchors associated with the given username.
	 *
	 * Adds the marker class to each link (see {@link applyMarkerClasses}) and adds the
	 * tooltip text in order of priority (see {@link getSortKey}).
	 *
	 * @param {UserLinks} userLinks
	 * @param {string} userName
	 * @param {MarkerData} markerData
	 * @returns {?string} The username if any link was marked up, or else `null`.
	 */
	static applyMarkup(userLinks, userName, markerData) {
		const links = userLinks.get(userName); // Get all links related to the user
		if (!links) {
			console.error('MarkBLocked: There\'s no link for User:' + userName);
			return null;
		}

		const { className, html, timestamp } = markerData;
		/** @type {TooltipEntry} */
		const entry = {
			key: LinkMarker.getSortKey(className, timestamp),
			html,
		};

		for (const link of links) {
			LinkMarker.applyMarkerClasses(className, link);

			const entries = LinkMarker.getTooltipEntries(link).slice();
			// Skip duplicates, e.g., when the same link is processed again
			if (!entries.some((e) => e.html === entry.html)) {
				entries.push(entry);
				entries.sort((a, b) => {
					// Sort lexicographically
					const aKey = a.key;
					const bKey = b.key;
					const len = Math.min(aKey.length, bKey.length);
					for (let i = 0; i < len; i++) {
						if (aKey[i] !== bKey[i]) {
							return aKey[i] - bKey[i];
						}
					}
					return aKey.length - bKey.length;
				});
			}
			LinkMarker.tooltipEntries.set(link, entries);
			link.classList.add('mbl-has-tooltip');
		}

		return userName;
	}

	/**
	 * @typedef {object} TooltipEntry
	 * @property {number[]} key The sort key from {@link LinkMarker.getSortKey}.
	 * @property {string} html The tooltip line, as safe HTML (see {@link LinkMarker.wikilinksToHtml}).
	 */
	/**
	 * Gets the tooltip entries of a link.
	 *
	 * @param {HTMLAnchorElement} link
	 * @returns {ReadonlyArray<TooltipEntry>} The entries in order of priority, or an empty array if there are none.
	 * @private
	 */
	static getTooltipEntries(link) {
		return LinkMarker.tooltipEntries.get(link) || [];
	}

	/**
	 * Removes the tooltip entries of a link.
	 *
	 * @param {HTMLAnchorElement} link
	 * @returns {void}
	 */
	static removeTooltipEntries(link) {
		LinkMarker.tooltipEntries.delete(link);
	}

	/**
	 * Gets a sort key that determines the order of tooltip lines on a link.
	 *
	 * Lines are ordered by:
	 * 1. The group of the marker class in {@link EXCLUSIVE_CLASS_GROUPS}.
	 * 2. The severity of the marker class within that group, the most severe first.
	 * 3. The timestamp of the block or lock, the newest first.
	 *
	 * @param {string} className
	 * @param {?string} timestamp
	 * @returns {number[]}
	 * @private
	 */
	static getSortKey(className, timestamp) {
		const groups = LinkMarker.EXCLUSIVE_CLASS_GROUPS;
		let groupIndex = groups.findIndex((group) => group.includes(className));
		let rank = 0;
		if (groupIndex === -1) {
			groupIndex = groups.length; // Unknown classes come last
		} else {
			rank = groups[groupIndex].indexOf(className);
		}
		const time = (timestamp && Date.parse(timestamp)) || 0;
		return [groupIndex, rank, -time];
	}

	/**
	 * Applies a marker class to the given link, resolving conflicts with existing marker classes.
	 *
	 * Classes in the same group of {@link EXCLUSIVE_CLASS_GROUPS} are mutually exclusive: only
	 * the most severe one is kept. Classes outside these groups are simply added.
	 *
	 * @param {string} className
	 * @param {HTMLAnchorElement} link
	 * @returns {void}
	 * @private
	 */
	static applyMarkerClasses(className, link) {
		const group = LinkMarker.EXCLUSIVE_CLASS_GROUPS.find((g) => g.includes(className));
		if (!group) {
			link.classList.add(className);
			return;
		}

		const rank = group.indexOf(className);
		for (let i = 0; i < group.length; i++) {
			if (!link.classList.contains(group[i])) {
				continue;
			}
			if (i <= rank) {
				return; // An equally or more severe marker is already applied
			}
			link.classList.remove(group[i]);
		}
		link.classList.add(className);
	}
}
/**
 * The tooltip entries of each marked link.
 *
 * These are kept in memory rather than in a `data-*` attribute, because page content can add
 * arbitrary `data-*` attributes, and the entries are rendered as HTML.
 *
 * @type {WeakMap<HTMLAnchorElement, TooltipEntry[]>}
 */
LinkMarker.tooltipEntries = new WeakMap();
/**
 * How long to wait, in milliseconds, before closing a tooltip after the pointer leaves its link.
 * This gives the pointer time to move onto the tooltip.
 */
LinkMarker.TOOLTIP_CLOSE_DELAY = 200;
/**
 * Groups of mutually exclusive marker classes, ordered from most to least severe.
 *
 * A sitewide temporary block is considered more severe than an indefinite partial block,
 * a deferred block that has yet to take effect is considered less severe than any enforced
 * block, and a global lock is considered more severe than any global block.
 *
 * @type {string[][]}
 */
LinkMarker.EXCLUSIVE_CLASS_GROUPS = [
	['mbl-blocked-indef', 'mbl-blocked-temp', 'mbl-blocked-partial', 'mbl-blocked-deferred'],
	['mbl-globally-locked', 'mbl-globally-blocked-indef', 'mbl-globally-blocked-temp'],
];
/**
 * Units for elapsed time formatting, from largest to smallest.
 *
 * * `msgKey` - The message key for the unit.
 * * `seconds` - The length of the unit in seconds.
 * * `withNext` - Whether the next smaller unit may follow this one (e.g., "1 year 9 months").
 *
 * A month is defined as 1/12 of a year so that the month count after a year never reaches 12.
 *
 * @type {{ msgKey: keyof Messages; seconds: number; withNext: boolean; }[]}
 */
LinkMarker.TIME_UNITS = [
	{ msgKey: 'tooltip-duration-years', seconds: 365 * 24 * 60 * 60, withNext: true },
	{ msgKey: 'tooltip-duration-months', seconds: 365 * 24 * 60 * 60 / 12, withNext: true },
	{ msgKey: 'tooltip-duration-days', seconds: 24 * 60 * 60, withNext: true },
	{ msgKey: 'tooltip-duration-hours', seconds: 60 * 60, withNext: true },
	{ msgKey: 'tooltip-duration-minutes', seconds: 60, withNext: false },
	{ msgKey: 'tooltip-duration-seconds', seconds: 1, withNext: false },
];

function nonwritePost() {
	return {
		headers: {
			'Promise-Non-Write-API-Action': '1',
		},
	};
}

/**
 * @template {object} T
 * @param {T} obj
 * @returns {Array<Extract<keyof T, string>>}
 */
function typedKeys(obj) {
	return /** @type {Array<Extract<keyof T, string>>} */ (Object.keys(obj));
}

/**
 * @param {unknown} value
 * @returns {value is string[]}
 */
function isStringArray(value) {
	return Array.isArray(value) && value.every((el) => typeof el === 'string');
}

/**
 * @param {number} days
 * @returns {number}
 */
function daysInSeconds(days) {
	return days * 24 * 60 * 60;
}

/**
 * Creates a new Set containing only the elements that satisfy the provided predicate.
 *
 * This function behaves similarly to `Array.prototype.filter`, but for `Set` instances.
 *
 * @template T The type of elements in the input set.
 * @param {Set<T>} set The input `Set` to filter.
 * @param {(value: T) => boolean} predicate A function that is called for each element in the set.
 * If it returns `true`, the element is included in the result.
 * @returns {Set<T>} A new `Set` containing only the elements for which the predicate returned `true`.
 */
function filterSet(set, predicate) {
	const /** @type {Set<T>} */ result = new Set();
	for (const item of set) {
		if (predicate(item)) {
			result.add(item);
		}
	}
	return result;
}

/**
 * @typedef {import('./window/MarkBLocked.d.ts').ConstructorConfig} ConstructorConfig
 * @typedef {import('./window/MarkBLocked.d.ts').UserOptions} UserOptions
 * @typedef {import('./window/MarkBLocked.d.ts').MediaWikiMessages} MediaWikiMessages
 * @typedef {import('./window/MarkBLocked.d.ts').Messages} Messages
 * @typedef {import('./window/MarkBLocked.d.ts').Initializer} Initializer
 * @typedef {import('./window/MarkBLocked.d.ts').SpecialPageAliases} SpecialPageAliases
 * @typedef {import('./window/MarkBLocked.d.ts').LinkRegex} LinkRegex
 * @typedef {import('./window/MarkBLocked.d.ts').ApiResponse} ApiResponse
 * @typedef {import('./window/MarkBLocked.d.ts').ApiResponseQueryListBlocks} ApiResponseQueryListBlocks
 * @typedef {import('./window/MarkBLocked.d.ts').ApiResponseQueryListBlocksRestrictions} ApiResponseQueryListBlocksRestrictions
 * @typedef {import('./window/MarkBLocked.d.ts').ApiResponseQueryListLogevents} ApiResponseQueryListLogevents
 * @typedef {import('./window/MarkBLocked.d.ts').DateFormatters} DateFormatters
 */

return MarkBLocked;
})();
// </nowiki>
