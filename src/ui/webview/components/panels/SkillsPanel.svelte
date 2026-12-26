<script>
    import { skillsList, skillSearch, skillEditorContentStore, useSkill, refreshSkills, readSkillForEdit, createCustomSkill, updateCustomSkill, deleteCustomSkill } from '../../state/skillStore';
    import { postToHost, showToast, openModal, skillsMarketplaceStore, skillsMarketplaceMetaStore } from '../../state/uiStore';
    import { tStore as t } from '../../i18n';
    import MarketplaceCapsule from '../hud/MarketplaceCapsule.svelte';

    let isRefreshing = false;
    let isEditorOpen = false;
    let editingSkill = null;
    let formName = '';
    let formCategory = 'custom';
    let formDesc = '';
    let formBody = '';

    $: filteredSkills = $skillsList.filter((s) => {
        if (!$skillSearch) return true;
        const q = $skillSearch.toLowerCase();
        return (
            (s.name && s.name.toLowerCase().includes(q)) ||
            (s.category && s.category.toLowerCase().includes(q)) ||
            (s.description && s.description.toLowerCase().includes(q))
        );
    });

    function handleRefreshSkills() {
        if (isRefreshing) return;
        isRefreshing = true;
        refreshSkills();
        showToast($t('skills.refreshed'));
        setTimeout(() => {
            isRefreshing = false;
        }, 600);
    }

    function handleRefreshMarketplace() {
        skillsMarketplaceMetaStore.update((m) => ({ ...m, loading: true }));
        postToHost({ type: 'refreshSkillsMarketplace', forceRefresh: true });
    }

    function handleMarketplaceOpen() {
        if ($skillsMarketplaceStore.length === 0 && !$skillsMarketplaceMetaStore.loading) {
            skillsMarketplaceMetaStore.update((m) => ({ ...m, loading: true }));
            postToHost({ type: 'refreshSkillsMarketplace', forceRefresh: false });
        }
    }

    function handleMarketplaceInstall(e) {
        const item = e.detail?.item;
        if (!item?.identifier) return;
        postToHost({ type: 'installMarketplaceSkill', identifier: item.identifier });
        showToast($t('marketplace.installing'));
    }

    function handleOpenSkillFile(skillPath) {
        if (skillPath) {
            postToHost({ type: 'openSkillFile', skillPath });
        }
    }

    function openCreateModal() {
        editingSkill = null;
        formName = '';
        formCategory = 'custom';
        formDesc = '';
        formBody = '';
        isEditorOpen = true;
    }

    $: if (isEditorOpen && editingSkill && $skillEditorContentStore && $skillEditorContentStore.skillPath === editingSkill.path) {
        formDesc = $skillEditorContentStore.description || formDesc;
        formBody = $skillEditorContentStore.body || '';
        skillEditorContentStore.set(null);
    }

    function openEditModal(skill) {
        editingSkill = skill;
        formName = skill.name;
        formCategory = skill.category || 'custom';
        formDesc = skill.description || '';
        formBody = '';
        isEditorOpen = true;
        if (skill.path) {
            readSkillForEdit(skill.path);
        }
    }

    function closeEditor() {
        isEditorOpen = false;
        editingSkill = null;
    }

    function handleSaveSkill() {
        if (!formName.trim() || !formBody.trim()) {
            showToast($t('skills.errorInvalid'));
            return;
        }
        if (editingSkill && editingSkill.path) {
            updateCustomSkill(editingSkill.path, formDesc.trim(), formBody.trim());
            showToast($t('skills.updatedToast'));
        } else {
            createCustomSkill(formName.trim(), formCategory.trim() || 'custom', formDesc.trim(), formBody.trim());
            showToast($t('skills.createdToast'));
        }
        closeEditor();
    }

    function promptDeleteSkill(skill) {
        openModal({
            icon: '🗑️',
            title: $t('modal.confirmTitle'),
            message: $t('skills.deleteConfirm'),
            callout: `${skill.category}/${skill.name}`,
            confirmLabel: $t('skills.deleteBtn'),
            cancelLabel: $t('modal.cancel'),
            onConfirm: () => {
                deleteCustomSkill(skill.path);
                showToast($t('skills.deletedToast'));
            }
        });
    }
</script>

<div class="panel-container skills-panel">
    <div class="panel-header">
        <div class="panel-title-row">
            <h3>{$t('skills.title')}</h3>
            <div class="panel-actions">
                <button type="button" class="btn-panel-action btn-primary-subtle" on:click={openCreateModal}>
                    <span class="btn-action-icon">＋</span>
                    <span>{$t('skills.createBtn')}</span>
                </button>
                <button type="button" class="btn-panel-action" on:click={handleRefreshSkills} disabled={isRefreshing}>
                    <span class="btn-action-icon {isRefreshing ? 'spinning' : ''}">↻</span>
                    <span>{$t('skills.refresh')}</span>
                </button>
            </div>
        </div>
        <p class="panel-desc">{$t('skills.desc')}</p>
        <MarketplaceCapsule
            mode="skills"
            items={$skillsMarketplaceStore}
            loading={$skillsMarketplaceMetaStore.loading}
            fromCache={$skillsMarketplaceMetaStore.fromCache}
            error={$skillsMarketplaceMetaStore.error}
            on:open={handleMarketplaceOpen}
            on:refresh={handleRefreshMarketplace}
            on:action={handleMarketplaceInstall}
        />
        <input
            type="text"
            bind:value={$skillSearch}
            class="search-input"
            placeholder={$t('skills.search')}
        />
    </div>

    <div id="skills-list" class="cards-list">
        {#if filteredSkills.length === 0}
            <div class="empty-state">
                <span class="empty-icon">⚡</span>
                <p>{$t('skills.empty')}</p>
            </div>
        {:else}
            {#each filteredSkills as skill (skill.path || skill.name)}
                <div class="skill-card" data-path={skill.path}>
                    <div class="skill-card-header">
                        <span class="card-title"><bdi>⚡ {skill.name}</bdi></span>
                        <div class="card-badges">
                            {#if skill.isRevoked}
                                <span class="chip-tag chip-archived-badge">{$t('skills.revoked')}</span>
                            {/if}
                            {#if skill.isCustom}
                                <span class="chip-tag chip-model">{$t('skills.custom')}</span>
                            {:else if skill.isLearned}
                                <span class="chip-tag chip-learned">🌟 {$t('skills.learned')}</span>
                            {:else}
                                <span class="chip-tag chip-count">{$t('skills.builtin')}</span>
                            {/if}
                            {#if skill.category}
                                <span class="chip-tag chip-count"><bdi>{skill.category}</bdi></span>
                            {/if}
                        </div>
                    </div>

                    <div class="card-desc bidi-plaintext" dir="auto">
                        {skill.description}
                    </div>

                    <div class="card-footer">
                        {#if skill.path}
                            <button
                                type="button"
                                class="btn-card-action btn-open-skill"
                                on:click={() => handleOpenSkillFile(skill.path)}
                            >
                                <span class="btn-action-icon">📄</span>
                                <span>{$t('skills.openFile')}</span>
                            </button>
                        {/if}
                        {#if skill.isCustom}
                            <button
                                type="button"
                                class="btn-card-action"
                                on:click={() => openEditModal(skill)}
                            >
                                <span class="btn-action-icon">✏️</span>
                                <span>{$t('skills.editBtn')}</span>
                            </button>
                            <button
                                type="button"
                                class="btn-card-action btn-delete-session"
                                on:click={() => promptDeleteSkill(skill)}
                            >
                                <span class="btn-action-icon">🗑️</span>
                                <span>{$t('skills.deleteBtn')}</span>
                            </button>
                        {/if}
                        <button
                            type="button"
                            class="btn-card-action btn-use-skill"
                            on:click={() => useSkill(skill)}
                        >
                            <span class="btn-action-icon">⚡</span>
                            <span>{$t('skills.useInChat')}</span>
                        </button>
                    </div>
                </div>
            {/each}
        {/if}
    </div>
</div>

{#if isEditorOpen}
    <div class="modal-overlay" role="dialog" aria-modal="true" aria-label={editingSkill ? $t('skills.editTitle') : $t('skills.createTitle')}>
        <div class="modal-card obsidian-card modal-form-card">
            <div class="modal-header modal-header-split">
                <div class="modal-header-left">
                    <span class="modal-icon">⚡</span>
                    <h4 class="modal-title">{editingSkill ? $t('skills.editTitle') : $t('skills.createTitle')}</h4>
                </div>
                <button type="button" class="modal-close-btn" on:click={closeEditor} aria-label={$t('modal.close')}>✕</button>
            </div>
            <div class="modal-body modal-form-body">
                <div class="form-group">
                    <label for="skill-name-input">{$t('skills.field.name')}</label>
                    <input id="skill-name-input" type="text" class="form-input" dir="ltr" bind:value={formName} disabled={Boolean(editingSkill)} placeholder={$t('skills.field.namePlaceholder')} />
                </div>
                <div class="form-group">
                    <label for="skill-cat-input">{$t('skills.field.category')}</label>
                    <input id="skill-cat-input" type="text" class="form-input" dir="ltr" bind:value={formCategory} disabled={Boolean(editingSkill)} placeholder={$t('skills.field.categoryPlaceholder')} />
                </div>
                <div class="form-group">
                    <label for="skill-desc-input">{$t('skills.field.desc')}</label>
                    <input id="skill-desc-input" type="text" class="form-input" dir="auto" bind:value={formDesc} placeholder={$t('skills.field.descPlaceholder')} />
                </div>
                <div class="form-group">
                    <label for="skill-body-input">{$t('skills.field.body')}</label>
                    <textarea id="skill-body-input" class="form-input skill-textarea" dir="auto" rows="6" bind:value={formBody} placeholder={$t('skills.field.bodyPlaceholder')}></textarea>
                </div>
            </div>
            <div class="modal-footer">
                <button type="button" class="btn-modal-cancel" on:click={closeEditor}>{$t('modal.cancel')}</button>
                <button type="button" class="btn-modal-confirm" on:click={handleSaveSkill}>{$t('skills.save')}</button>
            </div>
        </div>
    </div>
{/if}
