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
        agentActivity,
        catalogSyncStore,
        systemStatusStore,
        showToast
    } from '../../state/uiStore';
    import { locale, tStore as t } from '../../i18n';

    let modelFilter = 'all';
    let providerSearch = '';
    let isReconnecting = false;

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
        if (st === 'valid') return { cls: 'valid', text: `✓ ${translate('models.key.valid')}` };
        if (st === 'invalid') return { cls: 'invalid', text: `✗ ${translate('models.key.invalid')}` };
        if (st === 'oauth') return { cls: 'oauth', text: `🔐 ${translate('models.key.oauth')}` };
        if (st === 'local') return { cls: 'local', text: `🖥️ ${translate('models.key.local')}` };
        if (st === 'unverified') return { cls: 'unverified', text: `⚡ ${translate('models.key.unverified')}` };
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

    // Auto-snap selected provider if stale/missing (eliminates "(0 models)" empty dropdown)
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

    // Auto-select first available model if current selection is not in the filtered list
    $: if (availableModels.length > 0 && !availableModels.some((m) => m.id === $selectedModelId)) {
        $selectedModelId = availableModels[0].id;
    }

    // Sync selected provider and reasoning effort when modelConfig loads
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
        $agentActivity = {
            state: 'tool',
            label: $t('status.connecting'),
            detail: 'Hermes ACP'
        };
        postToHost({ type: 'reconnect' });
        showToast($t('settings.reconnecting'));
        setTimeout(() => {
            isReconnecting = false;
        }, 2500);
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

    <!-- Active Model Card -->
    <div class="active-model-card obsidian-card">
        <div class="card-tag">{$t('models.activeTag')}</div>
        <div class="active-model-title" dir="ltr">
            <bdi>{current.model ? current.model.split('/').pop()?.replace(/:free$/i, '') : '—'}</bdi>
        </div>
        <div class="active-model-provider">
            <span>{$t('models.operatorLabel')}</span>
            <bdi dir="ltr">{(current.provider || '').toUpperCase()}</bdi>
            <span>· 🧠 {$t('models.reasoningLabel')}:</span>
            <bdi dir="ltr">{current.reasoningEffort || $selectedReasoningEffort || 'high'}</bdi>
        </div>
        <div class="active-model-status">✓ {$t('models.readyStatus')}</div>
    </div>

    <!-- Configuration Form -->
    <div class="config-form-card obsidian-card">
        <h4>{$t('models.title')}</h4>

        <!-- Step 1: Provider / Operator (Top 20 Prioritized + Scrollable Catalog) -->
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
                    <button
                        type="button"
                        class="btn-live-sync"
                        on:click={handleEnvSync}
                        disabled={$catalogSyncStore.syncing}
                        title={$t('sync.refreshBtn')}
                    >
                        <span class={$catalogSyncStore.syncing ? 'spinning' : ''}>↻</span>
                        <span>{$t('sync.refreshBtn')}</span>
                    </button>
                </div>
                <div class="provider-scroll-list" id="select-provider" role="listbox" aria-label={$t('models.operatorLabel')}>
                    {#if topProviders.length > 0}
                        <div class="provider-section-divider">
                            <span>★ {$t('models.topOperators')}</span>
                            <span dir="ltr">{topProviders.length}</span>
                        </div>
                        {#each topProviders as prov (prov.id)}
                            {@const badge = keyBadgeInfo(prov, $t)}
                            <button
                                type="button"
                                class="provider-option-row {$selectedProviderId === prov.id ? 'active' : ''}"
                                on:click={() => selectProviderById(prov.id)}
                            >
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
                                <div class="provider-row-badges">
                                    <span class="key-badge {badge.cls}">{badge.text}</span>
                                </div>
                            </button>
                        {/each}
                    {/if}
                    {#if moreProviders.length > 0}
                        <div class="provider-section-divider">
                            <span>↓ {$t('models.moreOperators')}</span>
                            <span dir="ltr">{moreProviders.length}</span>
                        </div>
                        {#each moreProviders as prov (prov.id)}
                            {@const badge = keyBadgeInfo(prov, $t)}
                            <button
                                type="button"
                                class="provider-option-row {$selectedProviderId === prov.id ? 'active' : ''}"
                                on:click={() => selectProviderById(prov.id)}
                            >
                                <div class="provider-row-main">
                                    <span class="provider-row-title" dir="ltr"><bdi>#{prov.rank || '•'}</bdi> <bdi>{prov.name}</bdi></span>
                                    <span class="provider-row-meta">
                                        <span dir="ltr">{prov.id}</span>
                                        <span>· {$t('models.modelsCount', { count: prov.models?.length || 0 })}</span>
                                    </span>
                                </div>
                                <div class="provider-row-badges">
                                    <span class="key-badge {badge.cls}">{badge.text}</span>
                                </div>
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
                        {#if activeProvider.keyMasked}
                            <bdi dir="ltr">({activeProvider.keyMasked})</bdi>
                        {/if}
                        {#if activeProvider.keyDetail}
                            — <bdi>{activeProvider.keyDetail}</bdi>
                        {/if}
                    </span>
                {:else}
                    <span class="key-status-tag">⚠️ {$t('models.noKey')}</span>
                {/if}
            </div>
            <div class="input-with-button">
                {#if $isKeyVisible}
                    <input
                        type="text"
                        id="input-api-key"
                        dir="ltr"
                        bind:value={$apiKeyInput}
                        class="form-input"
                        placeholder={$t('models.apiKeyPlaceholder')}
                    />
                {:else}
                    <input
                        type="password"
                        id="input-api-key"
                        dir="ltr"
                        bind:value={$apiKeyInput}
                        class="form-input"
                        placeholder={$t('models.apiKeyPlaceholder')}
                    />
                {/if}
                <button
                    type="button"
                    class="btn-toggle"
                    on:click={() => ($isKeyVisible = !$isKeyVisible)}
                    title={$t('models.showHideKey')}
                >
                    {$isKeyVisible ? '🙈' : '👁️'}
                </button>
            </div>
            <span class="form-help">{$t('models.apiKeySaved')}</span>
        </div>

        <!-- Base URL (Optional) -->
        <div class="form-group">
            <label for="input-base-url">{$t('models.baseUrlLabel')}</label>
            <input
                type="text"
                id="input-base-url"
                dir="ltr"
                bind:value={$baseUrlInput}
                class="form-input"
                placeholder="https://api.example.com/v1"
            />
        </div>

        <!-- Step 3: Model Selection -->
        <div class="form-group">
            <div class="label-row">
                <label for="select-model">{$t('models.modelLabel')}</label>
                <div class="inline-meta-group">
                    <span class="model-count-label">({$t('models.modelsCount', { count: availableModels.length })})</span>
                    <button
                        type="button"
                        class="btn-icon-subtle"
                        title={$t('models.refreshModelsTitle')}
                        on:click={handleEnvSync}
                        disabled={$catalogSyncStore.syncing}
                    >
                        <span class={$catalogSyncStore.syncing ? 'spinning' : ''}>↻</span>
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
                <select id="select-model" class="form-select" dir="ltr" bind:value={$selectedModelId}>
                    {#each availableModels as m (m.id)}
                        <option value={m.id}>
                            [{m.tag}] {m.name}
                        </option>
                    {/each}
                </select>
            {/if}

            <div class="custom-model-toggle">
                <label class="checkbox-label">
                    <input type="checkbox" bind:checked={$isCustomModel} /> {$t('models.customCheck')}
                </label>
                {#if $isCustomModel}
                    <input
                        type="text"
                        dir="ltr"
                        bind:value={$customModelId}
                        class="form-input"
                        placeholder={$t('models.customPlaceholder')}
                        style="margin-top: 6px;"
                    />
                {/if}
            </div>
        </div>

        <!-- Step 4: Reasoning Effort -->
        <div class="form-group form-group-divider">
            <div class="label-row">
                <label for="select-reasoning">🧠 {$t('models.reasoningLabel')}</label>
                <span class="key-status-tag accent-tag">{$t('models.reasoningTag')}</span>
            </div>
            <select
                id="select-reasoning"
                class="form-select"
                value={$selectedReasoningEffort}
                on:change={handleReasoningEffortChange}
                disabled={!isReasoningSupported}
            >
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
                🚀 {$t('models.applyBtn')}
            </button>
        </div>
    </div>

    <!-- Integrated Settings, Environment Sync & System Status Card -->
    <div class="settings-card obsidian-card" style="margin-top: 20px;">
        <div class="card-section-header">
            <span class="section-icon">⚙️</span>
            <div class="section-title-wrap">
                <span class="section-title">{$t('settings.title')}</span>
                <p class="section-desc">{$t('settings.desc')}</p>
            </div>
        </div>

        <!-- Explicit Environment Sync (CLI / GUI / VS Code) -->
        <div class="env-sync-card">
            <div class="env-sync-header">
                <span class="setting-name">⇄ {$t('settings.envSyncTitle')}</span>
                <span class="env-sync-meta">
                    {$t('settings.lastSynced')}
                    <bdi dir="ltr">{formatLastSynced($catalogSyncStore.lastSyncedAt, $locale, $t('settings.neverSynced'))}</bdi>
                </span>
            </div>
            <p class="setting-desc">{$t('settings.envSyncDesc')}</p>
            <button
                type="button"
                class="btn-setting-action {$catalogSyncStore.syncing ? 'action-loading' : ''}"
                on:click={handleEnvSync}
                disabled={$catalogSyncStore.syncing}
            >
                <span class="btn-icon {$catalogSyncStore.syncing ? 'spinning' : ''}">↻</span>
                <div class="btn-text-wrap">
                    <span class="btn-main-label">
                        {$catalogSyncStore.syncing ? $t('settings.envSyncRunning') : $t('settings.envSyncBtn')}
                    </span>
                    {#if $catalogSyncStore.syncing && $catalogSyncStore.stageKey}
                        <span class="btn-sub-label">{$t($catalogSyncStore.stageKey)}</span>
                    {/if}
                </div>
            </button>
        </div>

        <!-- Auto-Sync on Startup Toggle -->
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
            <button
                type="button"
                class="btn-setting-action {isReconnecting ? 'action-loading' : ''}"
                on:click={handleReconnect}
                disabled={isReconnecting}
            >
                <span class="btn-icon {isReconnecting ? 'spinning' : ''}">↻</span>
                <div class="btn-text-wrap">
                    <span class="btn-main-label">
                        {isReconnecting ? $t('settings.reconnecting') : $t('models.reconnectBtn')}
                    </span>
                    <span class="btn-sub-label">{$t('settings.reconnectSub')}</span>
                </div>
            </button>

            <button type="button" class="btn-setting-action" on:click={handleRunSetup}>
                <span class="btn-icon">⚙️</span>
                <div class="btn-text-wrap">
                    <span class="btn-main-label">{$t('models.terminalSetupBtn')}</span>
                    <span class="btn-sub-label">{$t('settings.setupSub')}</span>
                </div>
            </button>
        </div>

        <!-- Auto-Approve Permissions -->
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

        <!-- Language Switcher Capsule -->
        <div class="setting-row setting-divider">
            <div class="setting-info">
                <span class="setting-name">{$t('models.langLabel')}</span>
                <span class="setting-desc">{$t('models.langDesc')}</span>
            </div>
            <div class="lang-capsule-toggle">
                <button
                    type="button"
                    class="lang-pill {$locale === 'fa' ? 'active' : ''}"
                    on:click={() => setLanguage('fa')}
                >
                    {$t('models.langFa')}
                </button>
                <button
                    type="button"
                    class="lang-pill {$locale === 'en' ? 'active' : ''}"
                    on:click={() => setLanguage('en')}
                >
                    {$t('models.langEn')}
                </button>
            </div>
        </div>

        <!-- Hermes Core & Native Tools Status (v1.1.0+) -->
        {#if $systemStatusStore}
            <div class="system-status-section setting-divider">
                <span class="setting-name">🩺 {$t('settings.systemStatusTitle')}</span>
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
                        <span class={$systemStatusStore.acpAvailable ? 'status-dot-ok' : 'status-dot-miss'}>
                            {$systemStatusStore.acpAvailable ? `● ${$t('settings.statusReady')}` : `○ ${$t('settings.statusMissing')}`}
                        </span>
                    </div>
                    <div class="system-status-item">
                        <span class="status-label">Chromium</span>
                        <span class={$systemStatusStore.chromiumAvailable ? 'status-dot-ok' : 'status-dot-miss'}>
                            {$systemStatusStore.chromiumAvailable ? `● ${$t('settings.statusReady')}` : `○ ${$t('settings.statusMissing')}`}
                        </span>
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
                        <span class="status-label">anydoc</span>
                        <span class={$systemStatusStore.anydocReady ? 'status-dot-ok' : 'status-dot-miss'}>
                            {$systemStatusStore.anydocReady ? `● ${$t('settings.statusReady')}` : `○ ${$t('settings.statusMissing')}`}
                        </span>
                    </div>
                    <div class="system-status-item">
                        <span class="status-label">nemo-relay</span>
                        <span class={$systemStatusStore.nemoRelayReady ? 'status-dot-ok' : 'status-dot-miss'}>
                            {$systemStatusStore.nemoRelayReady ? `● ${$t('settings.statusReady')}` : `○ ${$t('settings.statusMissing')}`}
                        </span>
                    </div>
                    <div class="system-status-item">
                        <span class="status-label">{$t('tab.plugins')}</span>
                        <span class="status-val" dir="ltr">{$systemStatusStore.pluginsCount}</span>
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
</div>
