import { writable, derived, get } from 'svelte/store';
import { fa } from './fa';
import { en } from './en';

export type Locale = 'fa' | 'en';

function detectInitialLocale(): Locale {
    if (typeof localStorage !== 'undefined') {
        const stored = localStorage.getItem('hermes_locale');
        if (stored === 'fa' || stored === 'en') return stored;
    }
    return 'en';
}

export const locale = writable<Locale>(detectInitialLocale());

export const direction = derived(locale, ($locale) => ($locale === 'fa' ? 'rtl' : 'ltr'));

let localeInitialized = false;
locale.subscribe((newLocale) => {
    if (localeInitialized && typeof localStorage !== 'undefined') {
        localStorage.setItem('hermes_locale', newLocale);
    }
    localeInitialized = true;
    if (typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.lang = newLocale;
        document.documentElement.dir = newLocale === 'fa' ? 'rtl' : 'ltr';
    }
});

export function formatMessage(template: string, params?: Record<string, string | number>): string {
    if (!params) return template;
    return template.replace(/\{(\w+)\}/g, (_match, k: string) =>
        Object.prototype.hasOwnProperty.call(params, k) ? String(params[k]) : `{${k}}`
    );
}

export function translate(loc: Locale, key: string, paramsOrFallback?: Record<string, string | number> | string, fallback?: string): string {
    const dict = loc === 'fa' ? fa : en;
    const other = loc === 'fa' ? en : fa;
    const raw = dict[key] ?? other[key];
    if (typeof paramsOrFallback === 'string') {
        return raw ?? paramsOrFallback ?? key;
    }
    const base = raw ?? fallback ?? key;
    return formatMessage(base, paramsOrFallback);
}

/** Reactive translation function store — use as `$t('key')` inside Svelte components. */
export const tStore = derived(locale, ($locale) => {
    return (key: string, paramsOrFallback?: Record<string, string | number> | string, fallback?: string): string =>
        translate($locale, key, paramsOrFallback, fallback);
});

/** Imperative translation helper for TS modules & event handlers. */
export function t(key: string, paramsOrFallback?: Record<string, string | number> | string, fallback?: string): string {
    return translate(get(locale), key, paramsOrFallback, fallback);
}
