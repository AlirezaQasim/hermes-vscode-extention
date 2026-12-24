import { writable } from 'svelte/store';
import type { ModelConfigData } from '../types';
import { postToHost, showToast } from './uiStore';
import { t } from '../i18n';

export const modelConfigStore = writable<ModelConfigData | null>(null);
export const selectedProviderId = writable<string>('openrouter');
export const selectedModelId = writable<string>('');
export const customModelId = writable<string>('');
export const isCustomModel = writable<boolean>(false);
export const apiKeyInput = writable<string>('');
export const isKeyVisible = writable<boolean>(false);
export const baseUrlInput = writable<string>('');
export const selectedReasoningEffort = writable<string>('high');

export function applyModelConfig(provider: string, model: string, apiKey?: string, baseUrl?: string, reasoningEffort?: string): void {
    postToHost({
        type: 'saveModelConfig',
        provider,
        model,
        apiKey: apiKey || '-',
        baseUrl: baseUrl || '-',
        reasoningEffort: reasoningEffort || 'high'
    });
    showToast(t('models.saveToast'));
}

export function applyReasoningEffort(effort: string): void {
    selectedReasoningEffort.set(effort);
    postToHost({
        type: 'updateReasoningEffort',
        effort
    });
    showToast(t('models.effortToast', { effort }));
}
