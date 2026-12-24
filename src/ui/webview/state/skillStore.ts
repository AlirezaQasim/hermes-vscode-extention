import { writable } from 'svelte/store';
import type { SkillInfo } from '../types';
import { activeTab, postToHost } from './uiStore';
import { sendUserPrompt } from './chatStore';

export const skillsList = writable<SkillInfo[]>([]);
export const skillSearch = writable<string>('');
export const skillEditorContentStore = writable<{ skillPath: string; description: string; body: string; timestamp: number } | null>(null);

export function useSkill(skill: SkillInfo): void {
    activeTab.set('chat');
    sendUserPrompt(`Use the skill "${skill.name}" from ${skill.category}: Please apply its instructions.`);
}

export function refreshSkills(): void {
    postToHost({ type: 'refreshSkills' });
}

export function readSkillForEdit(skillPath: string): void {
    postToHost({ type: 'readSkill', skillPath });
}

export function createCustomSkill(name: string, category: string, description: string, body: string): void {
    postToHost({ type: 'createSkill', name, category, description, body });
}

export function updateCustomSkill(skillPath: string, description: string, body: string): void {
    postToHost({ type: 'updateSkill', skillPath, description, body });
}

export function deleteCustomSkill(skillPath: string): void {
    postToHost({ type: 'deleteSkill', skillPath });
}
