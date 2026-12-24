/**
 * Options that control which types of user links are marked up based on block or lock status.
 */
export interface UserOptions {
	/**
	 * Whether to generate a portlet link to the config page.
	 */
	genportlet: boolean;
	/**
	 * Whether to mark up IPs that fall within locally blocked IP ranges.
	 */
	rangeblocks: boolean;
	/**
	 * Whether to mark up users who are globally locked.
	 */
	g_locks: boolean;
	/**
	 * Whether to mark up users and IPs that are globally blocked.
	 */
	g_blocks: boolean;
	/**
	 * Whether to mark up IPs that fall within globally blocked IP ranges.
	 */
	g_rangeblocks: boolean;
}

export interface ConstructorConfig {
	/**
	 * Optional default values for user options. These will be merged into the built-in defaults.
	 */
	defaultOptions?: Partial<UserOptions>;
	/**
	 * The key used for `mw.user.options`, defaulting to `userjs-markblocked-config`.
	 */
	optionKey?: string;
	/**
	 * If `true`, saves the options in global preferences.
	 */
	globalize?: boolean;
	/**
	 * A language object to merge into `MarkBLocked.i18n`. This allows customizing the default interface
	 * messages or adding new interface languages. For the latter to work, the {@link lang} property
	 * must also be set.
	 */
	i18n?: Record<string, Messages>;
	/**
	 * The language code to use for interface messages. Defaults to `en`.
	 */
	lang?: string;
}

export interface MediaWikiMessages {
	and: string;
	'word-separator': string;
	'comma-separator': string;
	blanknamespace: string;
	'logentry-partialblock-block-page': string;
	'logentry-partialblock-block-ns': string;
	'logentry-partialblock-block-action': string;
	'logentry-partialblock-block-createpage-ns': string;

	// 'ipb-action-create': string;
	// 'ipb-action-move': string;
	// 'ipb-action-thanks': string;
	// 'ipb-action-upload': string;
}

export interface Messages {
	'config-notify-notloaded': string;
	'config-label-heading': string;
	'config-label-fsgeneral': string;
	'config-label-genportlet': string;
	'config-label-fsmarkup': string;
	'config-help-resources': string;
	'config-label-rangeblocks': string;
	'config-label-g_locks': string;
	'config-label-g_blocks': string;
	'config-label-g_rangeblocks': string;
	'config-help-g_rangeblocks': string;
	'config-label-save': string;
	'config-label-saving': string;
	'config-notify-savedone': string;
	'config-notify-savefailed': string;
	'portlet-text': string;
	'portlet-title': string;
	'toggle-title-enabled': string;
	'toggle-title-disabled': string;
	'toggle-notify-enabled': string;
	'toggle-notify-disabled': string;
	'tooltip-expiry-indefinite': string;
	'tooltip-expiry-temporary': string;
	'tooltip-timeago': string;
	'tooltip-timeago-now': string;
	'tooltip-duration-pair': string;
	'tooltip-duration-years': string;
	'tooltip-duration-months': string;
	'tooltip-duration-days': string;
	'tooltip-duration-hours': string;
	'tooltip-duration-minutes': string;
	'tooltip-duration-seconds': string;
	'tooltip-usernamehidden': string;
	'tooltip-reasonhidden': string;
	'tooltip-nonediting-actions': string;
	'tooltip-restrictions-unknown': string;
	'tooltip-local-direct-blocked-sitewide': string;
	'tooltip-local-direct-blocked-partial': string;
	'tooltip-local-range-blocked-sitewide': string;
	'tooltip-local-range-blocked-partial': string;
	'tooltip-local-direct-blocked-deferred-sitewide': string;
	'tooltip-local-direct-blocked-deferred-partial': string;
	'tooltip-local-range-blocked-deferred-sitewide': string;
	'tooltip-local-range-blocked-deferred-partial': string;
	'tooltip-global-direct-blocked': string;
	'tooltip-global-range-blocked': string;
	'tooltip-global-locked': string;
	'tooltip-global-locked-nodetails': string;
}

export interface DateFormatters {
	/** Formats a date in the user's preferred time zone. */
	absolute: (date: Date) => string;
}

declare global {
	interface Window {
		MarkBLockedLoaded?: boolean;
	}
}

export interface Initializer {
	actionrestrictions: string[];
	specialpagealiases: SpecialPageAliases;
	userrights: Set<string>;
	userrights_meta: Set<string>;
}

export interface SpecialPageAliases {
	Contributions?: string[];
	IPContributions?: string[];
	GlobalContributions?: string[];
	CentralAuth?: string[];
}

/**
 * Regular expressions to collect user-related links.
 */
export interface LinkRegex {
	/**
	 * `/wiki/PAGENAME`: $1: PAGENAME
	 */
	article: RegExp;
	/**
	 * `/w/index.php?title=PAGENAME`: $1: PAGENAME
	 */
	script: RegExp;
	/**
	 * `^Special:(?:Contribs|CA)($|/)`
	 */
	special: RegExp;
	/**
	 * `^(?:Special:.../|User:)(USERNAME|CIDR)`: $1: USERNAME or CIDR
	 */
	user: RegExp;
}

export interface ApiResponse {
	paraminfo?: ApiResponseParaminfo;
	query?: ApiResponseQuery;
}

interface ApiResponseParaminfo {
	helpformat: string;
	modules: ApiResponseParaminfoModules[];
}

/** @see ApiBase::getHelpFlags */
type ApiResponseHelpFlags =
	| 'deprecated'
	| 'internal'
	| 'readrights'
	| 'writerights'
	| 'mustbeposted';

type ApiResponseParaminfoModulesHelpmessages<K extends string> = {
	[P in K]:
		| string
		| {
			// helpformat=raw
			key: string;
			params: string[];
			forvalue?: string;
		};
};

interface ApiResponseParaminfoModules extends
	Partial<Record<ApiResponseHelpFlags, true>>,
	ApiResponseParaminfoModulesHelpmessages<'description'>
{
	name: string;
	classname: string;
	path: string;
	group?: string;
	prefix: string;
	source?: string;
	sourcename?: string;
	licensetag?: string;
	licenselink?: string;
	helpurls: string[];
	examples?: Partial<ApiResponseParaminfoModulesHelpmessages<'description'>> & {
		query: string;
	};
	parameters: ApiResponseParaminfoModulesParameters[];
	templatedparameters: ApiResponseParaminfoModulesParameters[];
}

interface ApiResponseParaminfoModulesParameters extends
	Partial<ApiResponseParaminfoModulesHelpmessages<'description'>>
{
	index: number;
	name: string;
	// <- templatevars
	// Delegated to ParamValidator::getParamInfo
	type: string | string[];
	required: boolean;
	deprecated?: true;
	sensitive?: true;
	default?: unknown;
	multi: boolean;
	lowlimit?: number;
	highlimit?: number;
	limit?: number;
	allowsduplicates?: true;
	allspecifier?: string;
	[key: string]: unknown; // TypeDef::getParamInfo (can be articulated)
	// -- ParamValidator::getParamInfo end --
	tokentype?: string;
	// <- info
}

interface ApiResponseQuery {
	allmessages?: ApiResponseQueryMetaAllmessages[];
	namespaces?: Record<string, ApiResponseQueryMetaSiteinfoNamespaces>;
	userinfo?: ApiResponseQueryMetaUserinfo;
	specialpagealiases?: ApiResponseQueryMetaSiteinfoSpecialpagealiases[];
	blocks?: ApiResponseQueryListBlocks[];
	globalblocks?: ApiResponseQueryListGlobalblocks[];
	globalusers?: ApiResponseQueryListGlobalusers[];
	logevents?: ApiResponseQueryListLogevents[];
}

interface ApiResponseQueryMetaAllmessages {
	name: string;
	normalizedname: string;
	missing?: true;
	content?: string; // Missing if "missing" is true
}

export interface ApiResponseQueryMetaSiteinfoNamespaces {
	id: number;
	case: 'first-letter' | 'case-sensitive';
	name: string;
	subpages: boolean;
	canonical?: string;
	content: boolean;
	nonincludable: boolean;
	namespaceprotection?: string;
	defaultcontentmodel?: string;
}

interface ApiResponseQueryMetaUserinfo {
	id: number;
	name: string;
	rights?: string[];
}

interface ApiResponseQueryMetaSiteinfoSpecialpagealiases {
	realname: string;
	aliases: string[];
}

export interface ApiResponseQueryListBlocks {
	// bkprop=id
	// id: number;
	// bkprop=user
	/** Note: Missing for autoblocks */
	user: string;
	// bkprop=userid
	// userid: number;
	// bkprop=by
	by: string;
	// bkprop=byid
	// byid: number;
	// bkprop=timestamp
	timestamp: string;
	// bkprop=expiry
	expiry: string;
	'duration-l10n': string;
	// bkprop=reason
	reason: string;
	// bkprop=parsedreason
	// parsedreason: string;
	// bkprop=flags
	automatic: boolean;
	anononly: boolean;
	nocreate: boolean;
	autoblock: boolean;
	noemail: boolean;
	hidden: boolean;
	/** Since MW 1.47 */
	'block-hidden'?: boolean;
	/** Since MW 1.48 */
	deferred?: boolean;
	allowusertalk: boolean;
	partial: boolean;
	// bkprop=restrictions
	restrictions: never[] | ApiResponseQueryListBlocksRestrictions;
}

export interface ApiResponseQueryListBlocksRestrictions {
	pages?: ApiResponseQueryListBlocksPages[];
	namespaces?: number[];
	actions?: string[];
	createpagenamespaces?: number[];
}

interface ApiResponseQueryListBlocksPages {
	id: number;
	ns: number;
	title: string;
}

interface ApiResponseQueryListGlobalblocks {
	// bgprop=id
	// id: string;
	// bgprop=target
	target: string;
	anononly: boolean;
	'account-creation-disabled': boolean;
	'block-email': boolean;
	'autoblocking-enabled': boolean;
	automatic: boolean;
	// bgprop=by
	by: string;
	bywiki: string;
	// bgprop=timestamp
	timestamp: string;
	// bgprop=expiry
	expiry: string;
	// bgprop=reason
	reason: string;
	// bgprop=range
	// rangestart: string;
	// rangeend: string;
	// bgprop=localstatus
	/** Since MW 1.48 */
	localstatus?: 'enabled' | 'disabled';
}

interface ApiResponseQueryListGlobalusers {
	centralid?: number;
	name: string;
	invalid?: true;
	missing?: true;
	hidden?: true;
	suppressed?: true;
	locked?: boolean;
	locklogid?: number;
}

export interface ApiResponseQueryListLogevents {
	logid: number;

	actionhidden?: true;
	pageid?: number;
	logpage?: number;
	revid?: number;
	params?: {
		added?: string[];
		removed?: string[];
		0?: string;
		1?: string;
	};

	userhidden?: true;
	user?: string;
	userid?: number;
	temp?: true;
	anon?: true;

	timestamp: string;

	commenthidden?: true;
	comment?: string;
}
