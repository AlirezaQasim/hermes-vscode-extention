<script>
    import {
        modelConfigStore,
        selectedProviderId,
        selectedModelId,
        customModelId,
        isCustomModel,
        apiKeyInput,
        isKeyVisible,
        baseUrlInput,
        selectedReasoningEffort,
        applyModelConfig,
        applyReasoningEffort
    } from '../../state/modelStore';
    import {
        postToHost,
        autoApproveSetting,
        autoSyncOnStartupSetting,
        cwdSetting,
        appVersion,
        agentActivity,
        catalogSyncStore,
        systemStatusStore,
        goalSettingsStore,
        guardrailConfigStore,
        memoryFilesStore,
        remoteControlStore,
        showToast
    } from '../../state/uiStore';
    import { locale, tStore as t } from '../../i18n';
    import Icon from '../common/Icon.svelte';

    let settingsSubTab = 'provider'; // provider | goal | memory | remote | system
    let modelFilter = 'all';
    let providerSearch = '';
    let isReconnecting = false;

    // Remote Messaging Control drafts
    let draftRemote = { ...$remoteControlStore.settings };
    let draftApprovers = '';
    let remoteDirty = false;
    let approversDirty = false;

    $: if (!remoteDirty && $remoteControlStore?.settings) draftRemote = { ...$remoteControlStore.settings };
    $: if (!approversDirty && Array.isArray($remoteControlStore?.approvers)) draftApprovers = $remoteControlStore.approvers.join(', ');

    function openRemoteTab() {
        settingsSubTab = 'remote';
        postToHost({ type: 'loadRemoteControl' });
    }

    function saveRemoteSettings() {
        remoteDirty = false;
        postToHost({ type: 'saveRemoteSettings', settings: { ...draftRemote } });
    }

    function saveRemoteApprovers() {
        approversDirty = false;
        postToHost({ type: 'saveRemoteApprovers', approvers: draftApprovers });
    }

    function sendRemoteTestAlert() {
        const plat = draftRemote.mirrorPlatform
            || $remoteControlStore?.platforms?.find((p) => p.configured && p.hasHomeChannel)?.id
            || '';
        postToHost({ type: 'testMirrorAlert', platform: plat });
    }

    // Goal & Guardrail editable drafts
    let draftGoal = { ...$goalSettingsStore };
    let draftGuard = { ...$guardrailConfigStore };
    let goalDirty = false;
    let guardDirty = false;

    $: if (!goalDirty && $goalSettingsStore) draftGoal = { ...$goalSettingsStore };
    $: if (!guardDirty && $guardrailConfigStore) draftGuard = { ...$guardrailConfigStore };

    // Memory editor state
    let selectedMemKind = 'memory';
    let memDraft = '';
    let memLoadedKind = '';

    $: activeMemFile = $memoryFilesStore.find((f) => f.kind === selectedMemKind) || null;
    $: if (activeMemFile && memLoadedKind !== selectedMemKind) {
        memDraft = activeMemFile.content || '';
        memLoadedKind = selectedMemKind;
    }

    function openMemoryTab() {
        settingsSubTab = 'memory';
        postToHost({ type: 'loadMemoryFiles' });
    }

    function selectMemFile(kind) {
        selectedMemKind = kind;
        const found = $memoryFilesStore.find((f) => f.kind === kind);
        memDraft = found ? found.content : '';
        memLoadedKind = kind;
    }

    function saveMemoryFile() {
        postToHost({ type: 'saveMemoryFile', kind: selectedMemKind, content: memDraft });
    }

    function saveGoalSettings() {
        goalDirty = false;
        postToHost({ type: 'saveGoalSettings', settings: { ...draftGoal } });
    }

    function saveGuardrails() {
        guardDirty = false;
        postToHost({
            type: 'saveGuardrailConfig',
            patch: {
                compressionEnabled: Boolean(draftGuard.compressionEnabled),
                compressionThreshold: Number(draftGuard.compressionThreshold),
                warningsEnabled: Boolean(draftGuard.warningsEnabled),
                hardStopEnabled: Boolean(draftGuard.hardStopEnabled),
                hardStopExactFailure: Number(draftGuard.hardStopExactFailure),
                hardStopSameToolFailure: Number(draftGuard.hardStopSameToolFailure)
            }
        });
    }

    $: current = $modelConfigStore?.current || { provider: 'openrouter', model: '', baseUrl: '' };
    $: providers = $modelConfigStore?.providers || [];
    $: activeProvider = providers.find((p) => p.id === $selectedProviderId) || providers[0];
    $: filteredProviders = providers.filter((p) => {
        const q = providerSearch.trim().toLowerCase();
        if (!q) return true;
        return (p.id || '').toLowerCase().includes(q) || (p.name || '').toLowerCase().includes(q);
    });
    $: topProviders = filteredProviders.filter((p, idx) => (p.isTopPriority !== undefined ? p.isTopPriority : idx < 20));
    $: moreProviders = filteredProviders.filter((p, idx) => (p.isTopPriority !== undefined ? !p.isTopPriority : idx >= 20));

    function keyBadgeInfo(prov, translate) {
        const st = prov?.keyStatus || (prov?.hasKey ? 'unverified' : 'missing');
        if (st === 'valid') return { cls: 'valid', text: translate('models.key.valid') };
        if (st === 'invalid') return { cls: 'invalid', text: translate('models.key.invalid') };
        if (st === 'oauth') return { cls: 'oauth', text: translate('models.key.oauth') };
        if (st === 'local') return { cls: 'local', text: translate('models.key.local') };
        if (st === 'unverified') return { cls: 'unverified', text: translate('models.key.unverified') };
        if (st === 'offline') return { cls: 'offline', text: translate('models.key.offline') };
        return { cls: 'missing', text: translate('models.key.missing') };
    }

    $: availableModels = (activeProvider?.models || []).filter((m) => {
        if (modelFilter === 'all') return true;
        const tagLower = (m.tag || '').toLowerCase();
        const idLower = (m.id || '').toLowerCase();
        const nameLower = (m.name || '').toLowerCase();
        if (modelFilter === 'free') return tagLower.includes('free') || idLower.includes(':free') || nameLower.includes('free');
        if (modelFilter === 'top') return tagLower.includes('top') || tagLower.includes('recommended');
        if (modelFilter === 'fast') return tagLower.includes('fast');
        return true;
    });

    $: if (providers.length > 0 && !providers.some((p) => p.id === $selectedProviderId)) {
        const preferred = providers.find((p) => p.id === current.provider && (p.models?.length || 0) > 0)
            || providers.find((p) => (p.models?.length || 0) > 0)
            || providers[0];
        if (preferred) {
            $selectedProviderId = preferred.id;
            $selectedModelId = preferred.models?.[0]?.id || '';
            $baseUrlInput = preferred.baseUrl || current.baseUrl || '';
        }
    }

    $: if (availableModels.length > 0 && !availableModels.some((m) => m.id === $selectedModelId)) {
        $selectedModelId = availableModels[0].id;
    }

    $: if (current.provider && !$selectedModelId) {
        $selectedProviderId = current.provider;
        $selectedModelId = current.model;
        $baseUrlInput = current.baseUrl || '';
    }
    $: if (current.reasoningEffort && current.reasoningEffort !== $selectedReasoningEffort) {
        $selectedReasoningEffort = current.reasoningEffort;
    }

    function selectProviderById(pid) {
        $selectedProviderId = pid;
        const prov = providers.find((p) => p.id === pid);
        if (prov) {
            $selectedModelId = prov.models && prov.models.length > 0 ? (prov.models[0]?.id || '') : '';
            if (pid === current.provider && current.baseUrl && !current.baseUrl.includes('openrouter.ai')) {
                $baseUrlInput = current.baseUrl;
            } else {
                $baseUrlInput = prov.baseUrl || '';
            }
        }
        $apiKeyInput = '';
    }

    const effortKeys = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

    $: activeModelObj = activeProvider?.models?.find((m) => m.id === $selectedModelId);
    $: isReasoningSupported = activeModelObj ? activeModelObj.reasoning !== false : true;
    $: isReasoningMandatory = activeModelObj?.reasoningMandatory === true;
    $: rawEfforts = activeModelObj?.reasoningEfforts && activeModelObj.reasoningEfforts.length > 0
        ? activeModelObj.reasoningEfforts
        : effortKeys;

    function effortLabel(eff, translate) {
        const key = `models.effort.${eff}`;
        const val = translate(key);
        return val === key ? eff : val;
    }

    function handleReasoningEffortChange(e) {
        const val = e.target.value;
        $selectedReasoningEffort = val;
        applyReasoningEffort(val);
    }

    function handleSaveConfig() {
        const finalModel = $isCustomModel ? $customModelId.trim() : $selectedModelId;
        if (!finalModel) {
            showToast($t('models.selectModelToast'));
            return;
        }
        applyModelConfig($selectedProviderId, finalModel, $apiKeyInput, $baseUrlInput, $selectedReasoningEffort);
        $apiKeyInput = '';
    }

    function handleReconnect() {
        if (isReconnecting) return;
        isReconnecting = true;
        $agentActivity = { state: 'tool', label: $t('status.connecting'), detail: 'Hermes ACP' };
        postToHost({ type: 'reconnect' });
        showToast($t('settings.reconnecting'));
        setTimeout(() => { isReconnecting = false; }, 2500);
    }

    function handleRunSetup() {
        postToHost({ type: 'runSetupTerminal' });
        showToast($t('models.setupToast'));
    }

    function toggleAutoApprove() {
        const next = !$autoApproveSetting;
        $autoApproveSetting = next;
        postToHost({ type: 'updateSetting', key: 'autoApprovePermissions', value: next });
        showToast($t(next ? 'cmd.approve.enabled' : 'cmd.approve.disabled'));
    }

    function toggleAutoSyncOnStartup() {
        const next = !$autoSyncOnStartupSetting;
        $autoSyncOnStartupSetting = next;
        postToHost({ type: 'updateSetting', key: 'autoSyncOnStartup', value: next });
    }

    function setLanguage(next) {
        if ($locale === next) return;
        $locale = next;
        postToHost({ type: 'updateSetting', key: 'language', value: next });
    }

    function handleEnvSync() {
        postToHost({ type: 'syncCatalog', forceRefresh: true, source: 'manual' });
        postToHost({ type: 'refreshSystemStatus' });
        showToast($t('models.syncToast'));
    }

    function formatLastSynced(ts, loc, neverLabel) {
        if (!ts) return neverLabel;
        try {
            return new Date(ts).toLocaleTimeString(loc === 'fa' ? 'fa-IR' : 'en-US', {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit'
            });
        } catch {
            return new Date(ts).toLocaleTimeString();
        }
    }
</script>

<div class="panel-container models-panel">
    <div class="panel-header">
        <h3>{$t('models.title')}</h3>
        <p class="panel-desc">{$t('models.desc')}</p>
    </div>

    <!-- Clean 5-Section Sub-Tabs -->
    <div class="settings-subtabs" role="tablist">
        <button type="button" role="tab" aria-selected={settingsSubTab === 'provider'} class="subtab-btn {settingsSubTab === 'provider' ? 'active' : ''}" on:click={() => (settingsSubTab = 'provider')}>
            {$t('settings.tab.provider')}
        </button>
        <button type="button" role="tab" aria-selected={settingsSubTab === 'goal'} class="subtab-btn {settingsSubTab === 'goal' ? 'active' : ''}" on:click={() => (settingsSubTab = 'goal')}>
            {$t('settings.tab.goal')}
        </button>
        <button type="button" role="tab" aria-selected={settingsSubTab === 'memory'} class="subtab-btn {settingsSubTab === 'memory' ? 'active' : ''}" on:click={openMemoryTab}>
            {$t('settings.tab.memory')}
        </button>
        <button type="button" role="tab" aria-selected={settingsSubTab === 'remote'} class="subtab-btn {settingsSubTab === 'remote' ? 'active' : ''}" on:click={openRemoteTab}>
            {$t('settings.tab.remote')}
        </button>
        <button type="button" role="tab" aria-selected={settingsSubTab === 'system'} class="subtab-btn {settingsSubTab === 'system' ? 'active' : ''}" on:click={() => (settingsSubTab = 'system')}>
            {$t('settings.tab.system')}
        </button>
    </div>

    {#if settingsSubTab === 'provider'}
        <!-- Active Model Card (always visible below Top Bar in flex flow — zero clipping!) -->
        <div class="active-model-card portal-card">
            <div class="active-model-main">
                <div class="card-tag">{$t('models.activeTag')}</div>
                <div class="active-model-title" dir="ltr">
                    <bdi>{current.model ? current.model.split('/').pop()?.replace(/:free$/i, '') : '—'}</bdi>
                </div>
                <div class="active-model-provider">
                    <bdi dir="ltr">{(current.provider || '').toUpperCase()}</bdi>
                    <span>·</span>
                    <bdi dir="ltr">{current.reasoningEffort || $selectedReasoningEffort || 'high'}</bdi>
                </div>
            </div>
            <div class="active-model-status"><Icon name="check" size={12} /> <span>{$t('models.readyStatus')}</span></div>
        </div>

        <div class="config-form-card portal-card">
            <!-- Step 1: Provider / Operator -->
            <div class="form-group">
                <div class="label-row">
                    <label for="provider-search-input">{$t('models.operatorLabel')}</label>
                    <span class="model-count-label">({$t('models.operatorCount', { count: providers.length })})</span>
                </div>
                <div class="provider-picker-shell">
                    <div class="provider-picker-topbar">
                        <input
                            id="provider-search-input"
                            type="text"
                            class="provider-search-input"
                            bind:value={providerSearch}
                            placeholder={$t('models.searchProviders')}
                        />
                        <button type="button" class="btn-live-sync" on:click={handleEnvSync} disabled={$catalogSyncStore.syncing} title={$t('sync.refreshBtn')}>
                            <Icon name="refresh" size={12} className={$catalogSyncStore.syncing ? 'spinning' : ''} />
                            <span>{$t('sync.refreshBtn')}</span>
                        </button>
                    </div>
                    <div class="provider-scroll-list" id="select-provider" role="listbox" aria-label={$t('models.operatorLabel')}>
                        {#if topProviders.length > 0}
                            <div class="provider-section-divider">
                                <span>{$t('models.topOperators')}</span>
                                <span class="tabular" dir="ltr">{topProviders.length}</span>
                            </div>
                            {#each topProviders as prov (prov.id)}
                                {@const badge = keyBadgeInfo(prov, $t)}
                                <button type="button" class="provider-option-row {$selectedProviderId === prov.id ? 'active' : ''}" on:click={() => selectProviderById(prov.id)}>
                                    <div class="provider-row-main">
                                        <span class="provider-row-title" dir="ltr"><bdi>#{prov.rank || '•'}</bdi> <bdi>{prov.name}</bdi></span>
                                        <span class="provider-row-meta">
                                            <span dir="ltr">{prov.id}</span>
                                            <span>· {$t('models.modelsCount', { count: prov.models?.length || 0 })}</span>
                                            {#if prov.usageCount > 0}
                                                <span>· {$t('models.sessionsCount', { count: prov.usageCount })}</span>
                                            {/if}
                                        </span>
                                    </div>
                                    <span class="key-badge {badge.cls}">{badge.text}</span>
                                </button>
                            {/each}
                        {/if}
                        {#if moreProviders.length > 0}
                            <div class="provider-section-divider">
                                <span>{$t('models.moreOperators')}</span>
                                <span class="tabular" dir="ltr">{moreProviders.length}</span>
                            </div>
                            {#each moreProviders as prov (prov.id)}
                                {@const badge = keyBadgeInfo(prov, $t)}
                                <button type="button" class="provider-option-row {$selectedProviderId === prov.id ? 'active' : ''}" on:click={() => selectProviderById(prov.id)}>
                                    <div class="provider-row-main">
                                        <span class="provider-row-title" dir="ltr"><bdi>#{prov.rank || '•'}</bdi> <bdi>{prov.name}</bdi></span>
                                        <span class="provider-row-meta">
                                            <span dir="ltr">{prov.id}</span>
                                            <span>· {$t('models.modelsCount', { count: prov.models?.length || 0 })}</span>
                                        </span>
                                    </div>
                                    <span class="key-badge {badge.cls}">{badge.text}</span>
                                </button>
                            {/each}
                        {/if}
                    </div>
                </div>
            </div>

            <!-- Step 2: API Key -->
            <div class="form-group">
                <div class="label-row">
                    <label for="input-api-key">{$t('models.apiKeyLabel')}</label>
                    {#if activeProvider}
                        {@const activeBadge = keyBadgeInfo(activeProvider, $t)}
                        <span class="key-badge {activeBadge.cls}">
                            {activeBadge.text}
                            {#if activeProvider.keyMasked}<bdi dir="ltr">({activeProvider.keyMasked})</bdi>{/if}
                            {#if activeProvider.keyDetail} — <bdi>{activeProvider.keyDetail}</bdi>{/if}
                        </span>
                    {:else}
                        <span class="key-badge missing">{$t('models.noKey')}</span>
                    {/if}
                </div>
                <div class="input-with-button">
                    {#if $isKeyVisible}
                        <input type="text" id="input-api-key" dir="ltr" bind:value={$apiKeyInput} class="form-input" placeholder={$t('models.apiKeyPlaceholder')} />
                    {:else}
                        <input type="password" id="input-api-key" dir="ltr" bind:value={$apiKeyInput} class="form-input" placeholder={$t('models.apiKeyPlaceholder')} />
                    {/if}
                    <button type="button" class="btn-toggle" on:click={() => ($isKeyVisible = !$isKeyVisible)} title={$t('models.showHideKey')}>
                        {$isKeyVisible ? 'Hide' : 'Show'}
                    </button>
                </div>
                <span class="form-help">{$t('models.apiKeySaved')}</span>
            </div>

            <div class="form-group">
                <label for="input-base-url">{$t('models.baseUrlLabel')}</label>
                <input type="text" id="input-base-url" dir="ltr" bind:value={$baseUrlInput} class="form-input" placeholder="https://api.example.com/v1" />
            </div>

            <!-- Step 3: Model Selection -->
            <div class="form-group">
                <div class="label-row">
                    <label for="select-model">{$t('models.modelLabel')}</label>
                    <div class="inline-meta-group">
                        <span class="model-count-label tabular">({$t('models.modelsCount', { count: availableModels.length })})</span>
                        <button type="button" class="btn-icon-subtle" title={$t('models.refreshModelsTitle')} on:click={handleEnvSync} disabled={$catalogSyncStore.syncing}>
                            <Icon name="refresh" size={12} className={$catalogSyncStore.syncing ? 'spinning' : ''} />
                        </button>
                    </div>
                </div>

                <div class="filter-chips">
                    <button type="button" class="chip {modelFilter === 'all' ? 'active' : ''}" on:click={() => (modelFilter = 'all')}>{$t('models.filter.all')}</button>
                    <button type="button" class="chip {modelFilter === 'free' ? 'active' : ''}" on:click={() => (modelFilter = 'free')}>{$t('models.filter.free')}</button>
                    <button type="button" class="chip {modelFilter === 'top' ? 'active' : ''}" on:click={() => (modelFilter = 'top')}>{$t('models.filter.top')}</button>
                    <button type="button" class="chip {modelFilter === 'fast' ? 'active' : ''}" on:click={() => (modelFilter = 'fast')}>{$t('models.filter.fast')}</button>
                </div>

                {#if !$isCustomModel}
                    <select id="select-model" class="form-select portal-select" dir="ltr" bind:value={$selectedModelId}>
                        {#each availableModels as m (m.id)}
                            <option value={m.id}>[{m.tag}] {m.name}</option>
                        {/each}
                    </select>
                {/if}

                <div class="custom-model-toggle">
                    <label class="checkbox-label">
                        <input type="checkbox" bind:checked={$isCustomModel} /> {$t('models.customCheck')}
                    </label>
                    {#if $isCustomModel}
                        <input type="text" dir="ltr" bind:value={$customModelId} class="form-input" placeholder={$t('models.customPlaceholder')} style="margin-top: 6px;" />
                    {/if}
                </div>
            </div>

            <!-- Step 4: Reasoning Effort -->
            <div class="form-group">
                <div class="label-row">
                    <label for="select-reasoning">{$t('models.reasoningLabel')}</label>
                    <span class="key-status-tag accent-tag">{$t('models.reasoningTag')}</span>
                </div>
                <select id="select-reasoning" dir="ltr" class="form-select portal-select" value={$selectedReasoningEffort} on:change={handleReasoningEffortChange} disabled={!isReasoningSupported}>
                    {#if !isReasoningSupported}
                        <option value="none">{$t('models.reasoningUnsupported')}</option>
                    {:else}
                        {#each rawEfforts.filter((e) => !isReasoningMandatory || e !== 'none') as eff}
                            <option value={eff}>{effortLabel(eff, $t)}</option>
                        {/each}
                        {#if !isReasoningMandatory}
                            <option value="none">{$t('models.reasoningDisable')}</option>
                            <option value="default">{$t('models.reasoningDefault')}</option>
                        {/if}
                    {/if}
                </select>
                <span class="form-help">{$t('models.reasoningHelp')}</span>
            </div>

            <div class="form-actions">
                <button type="button" class="btn-apply-config" on:click={handleSaveConfig}>
                    {$t('models.applyBtn')}
                </button>
            </div>
        </div>
    {:else if settingsSubTab === 'goal'}
        <!-- Physically Persisted Goal Mode Architecture Options -->
        <div class="settings-card portal-card">
            <div class="card-section-header">
                <span class="section-icon"><Icon name="target" size={16} /></span>
                <div class="section-title-wrap">
                    <span class="section-title">{$t('goal.archTitle')}</span>
                    <p class="section-desc">{$t('goal.archDesc')}</p>
                </div>
            </div>

            <div class="setting-row setting-divider">
                <div class="setting-info">
                    <span class="setting-name">{$t('goal.envHint')}</span>
                    <span class="setting-desc">{$t('goal.envHintDesc')}</span>
                </div>
                <label class="switch">
                    <input type="checkbox" bind:checked={draftGoal.injectEnvContext} on:change={() => (goalDirty = true)} />
                    <span class="slider round"></span>
                </label>
            </div>

            <div class="setting-row setting-divider">
                <div class="setting-info">
                    <span class="setting-name">{$t('goal.requireVerify')}</span>
                    <span class="setting-desc">{$t('goal.requireVerifyDesc')}</span>
                </div>
                <label class="switch">
                    <input type="checkbox" bind:checked={draftGoal.requireVerification} on:change={() => (goalDirty = true)} />
                    <span class="slider round"></span>
                </label>
            </div>

            <div class="setting-row setting-divider">
                <div class="setting-info">
                    <span class="setting-name">{$t('goal.proposeScope')}</span>
                    <span class="setting-desc">{$t('goal.proposeScopeDesc')}</span>
                </div>
                <label class="switch">
                    <input type="checkbox" bind:checked={draftGoal.proposeBeforeOutOfScope} on:change={() => (goalDirty = true)} />
                    <span class="slider round"></span>
                </label>
            </div>

            <div class="setting-row setting-divider">
                <div class="setting-info">
                    <span class="setting-name">{$t('goal.injectAgents')}</span>
                    <span class="setting-desc">{$t('goal.injectAgentsDesc')}</span>
                </div>
                <label class="switch">
                    <input type="checkbox" bind:checked={draftGoal.injectAgentsMdSummary} on:change={() => (goalDirty = true)} />
                    <span class="slider round"></span>
                </label>
            </div>

            <div class="setting-row setting-divider">
                <div class="setting-info">
                    <span class="setting-name">{$t('goal.breakerToggle')}</span>
                    <span class="setting-desc">{$t('goal.breakerToggleDesc')}</span>
                </div>
                <label class="switch">
                    <input type="checkbox" bind:checked={draftGoal.circuitBreakerEnabled} on:change={() => (goalDirty = true)} />
                    <span class="slider round"></span>
                </label>
            </div>

            <div class="dual-number-row">
                <div class="form-group">
                    <label for="goal-cb-fails">{$t('goal.breakerFailures')}</label>
                    <input id="goal-cb-fails" type="number" min="2" max="20" class="form-input tabular" dir="ltr" bind:value={draftGoal.circuitBreakerFailures} on:input={() => (goalDirty = true)} />
                </div>
                <div class="form-group">
                    <label for="goal-cb-mins">{$t('goal.breakerMinutes')}</label>
                    <input id="goal-cb-mins" type="number" min="3" max="120" class="form-input tabular" dir="ltr" bind:value={draftGoal.circuitBreakerMinutes} on:input={() => (goalDirty = true)} />
                </div>
            </div>

            <button type="button" class="btn-apply-config" on:click={saveGoalSettings}>
                {$t('goal.saveBtn')}
            </button>
        </div>

        <!-- Direct Hermes Core config.yaml Guardrails -->
        <div class="settings-card portal-card">
            <div class="card-section-header">
                <span class="section-icon"><Icon name="shield" size={16} /></span>
                <div class="section-title-wrap">
                    <span class="section-title">{$t('goal.guardTitle')}</span>
                    <p class="section-desc">{$t('goal.guardDesc')}</p>
                </div>
            </div>

            <div class="setting-row setting-divider">
                <div class="setting-info">
                    <span class="setting-name">{$t('goal.compEnabled')}</span>
                </div>
                <label class="switch">
                    <input type="checkbox" bind:checked={draftGuard.compressionEnabled} on:change={() => (guardDirty = true)} />
                    <span class="slider round"></span>
                </label>
            </div>

            <div class="form-group" style="margin-top: 8px;">
                <div class="label-row">
                    <label for="guard-comp-threshold">{$t('goal.compThreshold')}</label>
                    <span class="model-count-label tabular" dir="ltr">{Math.round((Number(draftGuard.compressionThreshold) || 0.52) * 100)}%</span>
                </div>
                <input id="guard-comp-threshold" type="range" min="0.2" max="0.95" step="0.02" class="portal-range" bind:value={draftGuard.compressionThreshold} on:input={() => (guardDirty = true)} />
            </div>

            <div class="setting-row setting-divider">
                <div class="setting-info">
                    <span class="setting-name">{$t('goal.loopWarnings')}</span>
                </div>
                <label class="switch">
                    <input type="checkbox" bind:checked={draftGuard.warningsEnabled} on:change={() => (guardDirty = true)} />
                    <span class="slider round"></span>
                </label>
            </div>

            <div class="setting-row setting-divider">
                <div class="setting-info">
                    <span class="setting-name">{$t('goal.hardStop')}</span>
                    <span class="setting-desc">{$t('goal.hardStopDesc')}</span>
                </div>
                <label class="switch">
                    <input type="checkbox" bind:checked={draftGuard.hardStopEnabled} on:change={() => (guardDirty = true)} />
                    <span class="slider round"></span>
                </label>
            </div>

            <div class="dual-number-row">
                <div class="form-group">
                    <label for="guard-exact">{$t('goal.exactFail')}</label>
                    <input id="guard-exact" type="number" min="2" max="50" class="form-input tabular" dir="ltr" bind:value={draftGuard.hardStopExactFailure} on:input={() => (guardDirty = true)} />
                </div>
                <div class="form-group">
                    <label for="guard-same">{$t('goal.sameToolFail')}</label>
                    <input id="guard-same" type="number" min="2" max="50" class="form-input tabular" dir="ltr" bind:value={draftGuard.hardStopSameToolFailure} on:input={() => (guardDirty = true)} />
                </div>
            </div>

            <button type="button" class="btn-apply-config" on:click={saveGuardrails}>
                {$t('goal.saveYamlBtn')}
            </button>
        </div>
    {:else if settingsSubTab === 'memory'}
        <!-- Shared Hermes Memory & Workspace Rules Editor (Zero Separate DB) -->
        <div class="settings-card portal-card">
            <div class="card-section-header">
                <span class="section-icon"><Icon name="list" size={16} /></span>
                <div class="section-title-wrap">
                    <span class="section-title">{$t('memory.title')}</span>
                    <p class="section-desc">{$t('memory.desc')}</p>
                </div>
            </div>

            <div class="filter-chips" style="margin-bottom: 10px;">
                <button type="button" class="chip {selectedMemKind === 'memory' ? 'active' : ''}" on:click={() => selectMemFile('memory')}>MEMORY.md</button>
                <button type="button" class="chip {selectedMemKind === 'user' ? 'active' : ''}" on:click={() => selectMemFile('user')}>USER.md</button>
                <button type="button" class="chip {selectedMemKind === 'agents' ? 'active' : ''}" on:click={() => selectMemFile('agents')}>AGENTS.md</button>
            </div>

            {#if activeMemFile}
                <div class="memory-meta-row">
                    <code class="env-info-val" dir="ltr">{activeMemFile.path}</code>
                    <span class="tabular model-count-label {memDraft.length > activeMemFile.charLimit ? 'text-danger' : ''}" dir="ltr">
                        {memDraft.length} / {activeMemFile.charLimit} {$t('memory.chars')}
                    </span>
                </div>
                {#if !activeMemFile.exists}
                    <div class="form-help" style="margin-bottom: 6px;">{$t('memory.notCreated')}</div>
                {/if}
            {/if}

            <textarea
                class="memory-editor-textarea bidi-plaintext"
                dir="auto"
                rows="10"
                bind:value={memDraft}
                placeholder="Write concise durable rules, preferences, or conventions..."
            ></textarea>

            <div class="form-actions" style="margin-top: 10px;">
                <button type="button" class="btn-apply-config" on:click={saveMemoryFile}>
                    {$t('memory.saveBtn')}
                </button>
            </div>
        </div>
    {:else if settingsSubTab === 'remote'}
        <div class="settings-card portal-card remote-card">
            <div class="panel-title-row">
                <div class="card-section-header">
                    <span class="section-icon"><Icon name="plug" size={16} /></span>
                    <div class="section-title-wrap">
                        <span class="section-title">{$t('remote.title')}</span>
                        <p class="section-desc">{$t('remote.desc')}</p>
                    </div>
                </div>
                <button type="button" class="btn-panel-action" on:click={() => postToHost({ type: 'loadRemoteControl' })} disabled={$remoteControlStore.loading}>
                    <span class="btn-action-icon {$remoteControlStore.loading ? 'spinning' : ''}">↻</span>
                    <span>{$t('remote.refreshBtn')}</span>
                </button>
            </div>

            {#if $remoteControlStore.approversIsWildcard}
                <div class="remote-warning-box" role="alert">
                    <Icon name="shield" size={15} />
                    <div>
                        <div class="remote-warning-title">{$t('remote.wildcardTitle')}</div>
                        <div class="remote-warning-desc">{$t('remote.wildcardDesc')}</div>
                    </div>
                </div>
            {/if}

            <div class="remote-section">
                <label class="setting-name" for="remote-approvers-input">{$t('remote.approversLabel')}</label>
                <span class="setting-desc">{$t('remote.approversHint')}</span>
                <div class="remote-inline-form">
                    <input
                        id="remote-approvers-input"
                        type="text"
                        class="form-input"
                        dir="ltr"
                        bind:value={draftApprovers}
                        on:input={() => (approversDirty = true)}
                        placeholder="123456789"
                    />
                    <button type="button" class="btn-panel-action btn-primary-subtle" on:click={saveRemoteApprovers}>
                        {$t('remote.saveApproversBtn')}
                    </button>
                </div>
            </div>

            <div class="remote-section setting-divider">
                <div class="setting-row">
                    <div class="setting-info">
                        <span class="setting-name">{$t('remote.methodATitle')}</span>
                        <span class="setting-desc">{$t('remote.methodADesc')}</span>
                    </div>
                    <label class="switch">
                        <input type="checkbox" bind:checked={draftRemote.handoffEnabled} on:change={() => (remoteDirty = true)} />
                        <span class="slider round"></span>
                    </label>
                </div>
                <div class="form-group remote-field">
                    <label for="remote-handoff-plat">{$t('remote.defaultPlatform')}</label>
                    <select id="remote-handoff-plat" class="portal-select" dir="ltr" bind:value={draftRemote.defaultPlatform} on:change={() => (remoteDirty = true)}>
                        <option value="">{$t('remote.selectPlatform')}</option>
                        {#each $remoteControlStore.platforms as p (p.id)}
                            <option value={p.id}>{p.label} ({p.configured ? $t('remote.statusConfigured') : $t('remote.statusNotConfigured')})</option>
                        {/each}
                    </select>
                </div>
            </div>

            <div class="remote-section setting-divider">
                <div class="setting-row">
                    <div class="setting-info">
                        <span class="setting-name">{$t('remote.methodBTitle')}</span>
                        <span class="setting-desc">{$t('remote.methodBDesc')}</span>
                    </div>
                    <label class="switch">
                        <input type="checkbox" bind:checked={draftRemote.mirrorEnabled} on:change={() => (remoteDirty = true)} />
                        <span class="slider round"></span>
                    </label>
                </div>
                <div class="form-group remote-field">
                    <label for="remote-mirror-plat">{$t('remote.mirrorPlatform')}</label>
                    <select id="remote-mirror-plat" class="portal-select" dir="ltr" bind:value={draftRemote.mirrorPlatform} on:change={() => (remoteDirty = true)}>
                        <option value="">{$t('remote.selectPlatform')}</option>
                        {#each $remoteControlStore.platforms as p (p.id)}
                            <option value={p.id}>{p.label} ({p.configured ? $t('remote.statusConfigured') : $t('remote.statusNotConfigured')})</option>
                        {/each}
                    </select>
                </div>
                <div class="remote-checks">
                    <label class="checkbox-label">
                        <input type="checkbox" bind:checked={draftRemote.mirrorApprovals} on:change={() => (remoteDirty = true)} />
                        <span>{$t('remote.mirrorApprovals')}</span>
                    </label>
                    <label class="checkbox-label">
                        <input type="checkbox" bind:checked={draftRemote.mirrorTurnSummary} on:change={() => (remoteDirty = true)} />
                        <span>{$t('remote.mirrorSummary')}</span>
                    </label>
                    <label class="checkbox-label">
                        <input type="checkbox" bind:checked={draftRemote.mirrorToolProgress} on:change={() => (remoteDirty = true)} />
                        <span>{$t('remote.mirrorTools')}</span>
                    </label>
                    <label class="checkbox-label">
                        <input type="checkbox" bind:checked={draftRemote.mirrorIncludeDetails} on:change={() => (remoteDirty = true)} />
                        <span>{$t('remote.mirrorDetails')}</span>
                    </label>
                </div>
                <div class="remote-actions-row">
                    <button type="button" class="btn-apply-config" on:click={saveRemoteSettings}>
                        {$t('remote.saveRemoteBtn')}
                    </button>
                    <button type="button" class="btn-panel-action" on:click={sendRemoteTestAlert}>
                        <Icon name="send" size={12} />
                        <span>{$t('remote.testAlertBtn')}</span>
                    </button>
                </div>
            </div>

            <div class="remote-section setting-divider">
                <div class="panel-title-row">
                    <span class="setting-name">{$t('remote.platformsTitle')} ({$remoteControlStore.platforms.length})</span>
                    <button type="button" class="btn-panel-action" on:click={handleRunSetup}>
                        <Icon name="terminal" size={12} />
                        <span>{$t('remote.configureTerminalBtn')}</span>
                    </button>
                </div>
                {#if $remoteControlStore.platforms.length === 0}
                    <div class="tasks-empty">{$remoteControlStore.error || $t('remote.platformsEmpty')}</div>
                {:else}
                    <div class="remote-platforms-grid">
                        {#each $remoteControlStore.platforms as p (p.id)}
                            <div class="remote-platform-row">
                                <span class="remote-platform-name" dir="ltr">{p.label}</span>
                                <div class="remote-platform-badges">
                                    <span class="chip-tag {p.configured ? 'chip-learned' : 'chip-count'}">
                                        {p.configured ? $t('remote.statusConfigured') : $t('remote.statusNotConfigured')}
                                    </span>
                                    {#if p.hasHomeChannel}
                                        <span class="chip-tag chip-handoff">{$t('remote.homeReady')}</span>
                                    {:else if p.configured}
                                        <span class="chip-tag chip-warn">{$t('remote.noHome')}</span>
                                    {/if}
                                    {#if p.hasAllowlist}
                                        <span class="chip-tag chip-count">{$t('remote.allowlistReady')}</span>
                                    {/if}
                                </div>
                            </div>
                        {/each}
                    </div>
                {/if}
            </div>
        </div>
    {:else}
        <!-- System, Sync, Language & Health -->
        <div class="settings-card portal-card">
            <div class="card-section-header">
                <span class="section-icon"><Icon name="sliders" size={16} /></span>
                <div class="section-title-wrap">
                    <span class="section-title">{$t('settings.title')}</span>
                    <p class="section-desc">{$t('settings.desc')}</p>
                </div>
            </div>

            <div class="env-sync-card">
                <div class="env-sync-header">
                    <span class="setting-name">{$t('settings.envSyncTitle')}</span>
                    <span class="env-sync-meta tabular">
                        {$t('settings.lastSynced')}
                        <bdi dir="ltr">{formatLastSynced($catalogSyncStore.lastSyncedAt, $locale, $t('settings.neverSynced'))}</bdi>
                    </span>
                </div>
                <p class="setting-desc">{$t('settings.envSyncDesc')}</p>
                <button type="button" class="btn-setting-action {$catalogSyncStore.syncing ? 'action-loading' : ''}" on:click={handleEnvSync} disabled={$catalogSyncStore.syncing}>
                    <Icon name="refresh" size={14} className={$catalogSyncStore.syncing ? 'spinning' : ''} />
                    <div class="btn-text-wrap">
                        <span class="btn-main-label">{$catalogSyncStore.syncing ? $t('settings.envSyncRunning') : $t('settings.envSyncBtn')}</span>
                        {#if $catalogSyncStore.syncing && $catalogSyncStore.stageKey}
                            <span class="btn-sub-label">{$t($catalogSyncStore.stageKey)}</span>
                        {/if}
                    </div>
                </button>
            </div>

            <div class="setting-row setting-divider">
                <div class="setting-info">
                    <span class="setting-name">{$t('settings.autoSyncLabel')}</span>
                    <span class="setting-desc">{$t('settings.autoSyncDesc')}</span>
                </div>
                <label class="switch">
                    <input type="checkbox" checked={$autoSyncOnStartupSetting} on:change={toggleAutoSyncOnStartup} />
                    <span class="slider round"></span>
                </label>
            </div>

            <div class="setting-actions-grid" style="margin-top: 8px;">
                <button type="button" class="btn-setting-action {isReconnecting ? 'action-loading' : ''}" on:click={handleReconnect} disabled={isReconnecting}>
                    <Icon name="refresh" size={14} className={isReconnecting ? 'spinning' : ''} />
                    <div class="btn-text-wrap">
                        <span class="btn-main-label">{isReconnecting ? $t('settings.reconnecting') : $t('models.reconnectBtn')}</span>
                        <span class="btn-sub-label">{$t('settings.reconnectSub')}</span>
                    </div>
                </button>
                <button type="button" class="btn-setting-action" on:click={handleRunSetup}>
                    <Icon name="terminal" size={14} />
                    <div class="btn-text-wrap">
                        <span class="btn-main-label">{$t('models.terminalSetupBtn')}</span>
                        <span class="btn-sub-label">{$t('settings.setupSub')}</span>
                    </div>
                </button>
            </div>

            <div class="setting-row setting-divider">
                <div class="setting-info">
                    <span class="setting-name">{$t('models.autoApprove')}</span>
                    <span class="setting-desc">{$t('models.autoApproveDesc')}</span>
                </div>
                <label class="switch">
                    <input type="checkbox" checked={$autoApproveSetting} on:change={toggleAutoApprove} />
                    <span class="slider round"></span>
                </label>
            </div>

            <div class="setting-row setting-divider">
                <div class="setting-info">
                    <span class="setting-name">{$t('models.langLabel')}</span>
                    <span class="setting-desc">{$t('models.langDesc')}</span>
                </div>
                <div class="lang-capsule-toggle">
                    <button type="button" class="lang-pill {$locale === 'fa' ? 'active' : ''}" on:click={() => setLanguage('fa')}>{$t('models.langFa')}</button>
                    <button type="button" class="lang-pill {$locale === 'en' ? 'active' : ''}" on:click={() => setLanguage('en')}>{$t('models.langEn')}</button>
                </div>
            </div>

            {#if $systemStatusStore}
                <div class="system-status-section setting-divider">
                    <span class="setting-name">{$t('settings.systemStatusTitle')}</span>
                    <div class="system-status-grid">
                        <div class="system-status-item">
                            <span class="status-label">Hermes Core</span>
                            <span class="status-val" dir="ltr">{$systemStatusStore.hermesVersion || '—'}</span>
                        </div>
                        <div class="system-status-item">
                            <span class="status-label">Config Schema</span>
                            <span class="status-val" dir="ltr">{$systemStatusStore.configFormat || '—'}</span>
                        </div>
                        <div class="system-status-item">
                            <span class="status-label">ACP Adapter</span>
                            <span class={$systemStatusStore.acpAvailable ? 'status-dot-ok' : 'status-dot-miss'}>{$systemStatusStore.acpAvailable ? $t('settings.statusReady') : $t('settings.statusMissing')}</span>
                        </div>
                        <div class="system-status-item">
                            <span class="status-label">Chromium</span>
                            <span class={$systemStatusStore.chromiumAvailable ? 'status-dot-ok' : 'status-dot-miss'}>{$systemStatusStore.chromiumAvailable ? $t('settings.statusReady') : $t('settings.statusMissing')}</span>
                        </div>
                        <div class="system-status-item">
                            <span class="status-label">cua-driver</span>
                            <span class="status-val" dir="ltr">{$systemStatusStore.cuaDriverVersion || $t('settings.statusMissing')}</span>
                        </div>
                        <div class="system-status-item">
                            <span class="status-label">Node Runtime</span>
                            <span class="status-val" dir="ltr">{$systemStatusStore.nodeVersion || '—'}</span>
                        </div>
                        <div class="system-status-item">
                            <span class="status-label">{$t('settings.extensionVersion')}</span>
                            <span class="status-val tabular" dir="ltr">{$appVersion ? `v${$appVersion}` : '—'}</span>
                        </div>
                    </div>
                </div>
            {/if}

            <div class="env-info-list" style="margin-top: 12px;">
                <div class="env-info-item">
                    <span class="env-info-key">{$t('settings.cwdLabel')}</span>
                    <code class="env-info-val" dir="ltr">{$cwdSetting || $t('settings.workspaceRoot')}</code>
                </div>
                <div class="env-info-item">
                    <span class="env-info-key">{$t('settings.cfgFileLabel')}</span>
                    <code class="env-info-val" dir="ltr">%LOCALAPPDATA%\hermes\config.yaml</code>
                </div>
            </div>
        </div>
    {/if}
</div>
