<script>
    import { onMount } from 'svelte';
    import {
        activeTab,
        isConnected,
        autoApproveSetting,
        autoSyncOnStartupSetting,
        cwdSetting,
        appVersion,
        agentActivity,
        modalStore,
        closeModal,
        openModal,
        notificationsStore,
        isNotifTrayOpen,
        dismissNotification,
        clearNotifications,
        showToast,
        voiceTranscriptStore,
        catalogSyncStore,
        pluginsListStore,
        pluginsCatalogMetaStore,
        skillsMarketplaceStore,
        skillsMarketplaceMetaStore,
        connectorsListStore,
        connectorsMetaStore,
        connectorConnectingStore,
        mcpServersStore,
        planTasksStore,
        tasksDrawerOpenStore,
        tasksPinnedStore,
        systemStatusStore,
        goalSettingsStore,
        guardrailConfigStore,
        memoryFilesStore,
        remoteControlStore,
        postToHost
    } from '../state/uiStore';
    import {
        messages,
        currentSessionId,
        sessionTitle,
        tokenUsage,
        isStreaming,
        attachmentsStore,
        addAttachment,
        projectFoldersStore,
        currentCwdStore,
        requestContextCompression
    } from '../state/chatStore';
    import { sessionsList } from '../state/sessionStore';
    import { skillsList, skillEditorContentStore } from '../state/skillStore';
    import { modelConfigStore, selectedReasoningEffort } from '../state/modelStore';
    import { locale, direction, tStore as t } from '../i18n';

    import HudNavbar from './hud/HudNavbar.svelte';
    import TasksActivityStrip from './hud/TasksActivityStrip.svelte';
    import Icon from './common/Icon.svelte';
    import MissionHub from './chat/MissionHub.svelte';
    import ChatTimeline from './chat/ChatTimeline.svelte';
    import CommandCapsule from './chat/CommandCapsule.svelte';
    import SketchModal from './chat/SketchModal.svelte';
    import SessionsPanel from './panels/SessionsPanel.svelte';
    import SkillsPanel from './panels/SkillsPanel.svelte';
    import PluginsPanel from './panels/PluginsPanel.svelte';
    import ConnectorsPanel from './panels/ConnectorsPanel.svelte';
    import McpPanel from './panels/McpPanel.svelte';
    import ModelsPanel from './panels/ModelsPanel.svelte';

    let lastHostLanguage = null;
    let topStackEl;
    let headerWrapEl;
    let tasksStripComp;
    let composerDockEl;
    let timelineTopPad = 76;
    let timelineBottomPad = 128;
    let panelTopPad = 64;
    let notifTopOffset = 60;

    function syncOverlayPadding() {
        const hdrH = headerWrapEl ? headerWrapEl.offsetHeight : 50;
        panelTopPad = Math.max(60, hdrH + 16);
        notifTopOffset = Math.max(58, hdrH + 14);

        const dockVisible = $activeTab === 'chat' && tasksStripComp;
        const collapsedH = dockVisible && typeof tasksStripComp.getCollapsedHeight === 'function'
            ? tasksStripComp.getCollapsedHeight()
            : 0;
        const tasksExpandedH = dockVisible && tasksStripComp && typeof tasksStripComp.getTotalHeight === 'function'
            ? tasksStripComp.getTotalHeight()
            : collapsedH;
        const fullTopH = topStackEl ? topStackEl.offsetHeight : hdrH;

        let topUsed;
        if ($tasksPinnedStore && $tasksDrawerOpenStore && dockVisible) {
            topUsed = fullTopH;
        } else if (tasksExpandedH > collapsedH && fullTopH > 0) {
            // Subtract only the unpinned expanded drawer body height so banners & header ALWAYS reserve space!
            topUsed = Math.max(hdrH, fullTopH - Math.max(0, tasksExpandedH - collapsedH));
        } else {
            topUsed = fullTopH;
        }
        timelineTopPad = Math.max(64, topUsed + 16);
        timelineBottomPad = Math.max(112, (composerDockEl ? composerDockEl.offsetHeight : 96) + 16);
    }

    $: if ($activeTab || $tasksPinnedStore !== undefined || $tasksDrawerOpenStore !== undefined || $isConnected !== undefined || $tokenUsage !== undefined) {
        if (typeof requestAnimationFrame !== 'undefined') requestAnimationFrame(syncOverlayPadding);
    }

    function syncLocaleFromHost(hostLang) {
        if (hostLang !== 'fa' && hostLang !== 'en') return;
        const stored = typeof localStorage !== 'undefined' ? localStorage.getItem('hermes_locale') : null;
        if (!stored || (lastHostLanguage !== null && lastHostLanguage !== hostLang)) {
            $locale = hostLang;
        }
        lastHostLanguage = hostLang;
    }

    onMount(() => {
        const handleOutsideClick = (e) => {
            if ($isNotifTrayOpen && !e.target.closest('#hud-notif-bell') && !e.target.closest('#notif-tray-panel')) {
                $isNotifTrayOpen = false;
            }
        };

        const handleMessage = (event) => {
            const data = event.data;
            if (!data) return;

            if (data.type === 'streamChunk') {
                if (data.liveTurn !== false) {
                    $isStreaming = true;
                }
                if (data.agentActivity) {
                    $agentActivity = data.agentActivity;
                    if (data.agentActivity.state === 'idle') $isStreaming = false;
                }
                if (data.liveTurn === false) return;
                messages.update((list) => {
                    let lastMsg = list[list.length - 1];
                    if (!lastMsg || lastMsg.role !== 'assistant') {
                        lastMsg = { id: `msg-${Date.now()}`, role: 'assistant', content: '', thinking: '', timestamp: new Date() };
                        list.push(lastMsg);
                    }
                    if (data.chunkType === 'thought') {
                        lastMsg.thinking = data.thinking !== undefined ? data.thinking : ((lastMsg.thinking || '') + (data.text || ''));
                    } else if (data.chunkType === 'content') {
                        lastMsg.content = data.content !== undefined ? data.content : ((lastMsg.content || '') + (data.text || ''));
                    }
                    return list;
                });
                return;
            }

            if (data.type === 'toolCall') {
                if (data.liveTurn !== false) {
                    $isStreaming = true;
                }
                if (data.agentActivity) {
                    $agentActivity = data.agentActivity;
                    if (data.agentActivity.state === 'idle') $isStreaming = false;
                }
                messages.update((list) => {
                    const tcId = data.toolCall?.id;
                    if (tcId) {
                        for (let i = list.length - 1; i >= 0; i--) {
                            const m = list[i];
                            if (!Array.isArray(m.toolCalls)) continue;
                            const idx = m.toolCalls.findIndex((item) => item.id === tcId);
                            if (idx !== -1) {
                                m.toolCalls[idx] = { ...m.toolCalls[idx], ...data.toolCall };
                                return list;
                            }
                        }
                    }
                    if (data.liveTurn === false) return list;
                    let lastMsg = list[list.length - 1];
                    if (!lastMsg || lastMsg.role !== 'assistant') {
                        lastMsg = { id: `msg-${Date.now()}`, role: 'assistant', content: '', thinking: '', toolCalls: [], timestamp: new Date() };
                        list.push(lastMsg);
                    }
                    lastMsg.toolCalls = lastMsg.toolCalls || [];
                    lastMsg.toolCalls.push(data.toolCall);
                    return list;
                });
                return;
            }

            if (data.type === 'toolCallUpdate') {
                if (data.agentActivity) {
                    $agentActivity = data.agentActivity;
                    if (data.agentActivity.state === 'idle') $isStreaming = false;
                }
                messages.update((list) => {
                    const targetId = data.update?.id;
                    if (!targetId) return list;
                    for (let i = list.length - 1; i >= 0; i--) {
                        const m = list[i];
                        if (!Array.isArray(m.toolCalls)) continue;
                        const tc = m.toolCalls.find((item) => item.id === targetId);
                        if (tc) {
                            tc.status = data.update.status || 'done';
                            if (data.update.result !== undefined) tc.result = data.update.result;
                            if (data.update.error !== undefined) tc.error = data.update.error;
                            return list;
                        }
                    }
                    return list;
                });
                return;
            }

            if (data.type === 'turnComplete') {
                $isStreaming = false;
                $agentActivity = data.agentActivity || { state: 'idle', label: 'Local CLI' };
                return;
            }

            if (data.type === 'attachmentsSelected') {
                if (data.attachments && Array.isArray(data.attachments)) {
                    attachmentsStore.update((list) => [...list, ...data.attachments]);
                }
                return;
            }

            if (data.type === 'projectFolders') {
                if (data.folders) projectFoldersStore.set(data.folders);
                if (data.currentCwd) currentCwdStore.set(data.currentCwd);
                return;
            }

            if (data.type === 'chatCleared') {
                messages.set([]);
                attachmentsStore.set([]);
                isStreaming.set(false);
                if (data.sessionId) currentSessionId.set(data.sessionId);
                showToast($t('modal.clearChatSuccess'));
                return;
            }

            if (data.type === 'contextCompressed') {
                if (data.success) showToast($t('modal.compressSuccess'));
                else showToast(`⚠️ ${data.error || $t('modal.compressError')}`);
                return;
            }

            if (data.type === 'voiceRecordingState') {
                if (data.state === 'recording') showToast(`🎙️ ${$t('voice.recording')}`);
                else if (data.state === 'processing') showToast(`⏳ ${$t('voice.processing')}`);
                else if (data.state === 'error') showToast(`⚠️ ${data.error || $t('voice.error')}`);
                return;
            }

            if (data.type === 'voiceAttachmentResult') {
                if (data.attachment) {
                    addAttachment(data.attachment);
                    showToast(`🎙️ ${$t('voice.attached')}`);
                    if (data.warning) setTimeout(() => showToast(data.warning), 1500);
                }
                return;
            }

            if (data.type === 'voiceTranscriptionResult') {
                if (data.success && data.text) {
                    voiceTranscriptStore.set({ text: data.text, timestamp: Date.now() });
                    showToast(`🎙️ ${$t('voice.transcribed')}`);
                } else {
                    showToast(`⚠️ ${$t('voice.transcribeError')}: ${data.error || $t('voice.noResponse')}`);
                }
                return;
            }

            if (data.type === 'catalogSyncState') {
                if (data.catalogSyncState) catalogSyncStore.set(data.catalogSyncState);
                return;
            }

            if (data.type === 'pluginsList') {
                if (Array.isArray(data.plugins)) pluginsListStore.set(data.plugins);
                pluginsCatalogMetaStore.set({ fromCache: Boolean(data.fromCache), error: data.catalogError || null });
                if (data.catalogError) showToast(`⚠️ ${$t('plugins.catalogError')}`);
                return;
            }

            if (data.type === 'skillsMarketplaceList') {
                if (Array.isArray(data.skills)) skillsMarketplaceStore.set(data.skills);
                skillsMarketplaceMetaStore.set({
                    fromCache: Boolean(data.fromCache),
                    error: data.error || null,
                    loading: false
                });
                return;
            }

            if (data.type === 'skillMarketplaceInstallResult') {
                if (data.success) showToast($t('marketplace.installDone', { name: data.identifier || '' }));
                else showToast(`⚠️ ${$t('marketplace.installError', { name: data.identifier || '', error: data.output || '' })}`);
                return;
            }

            if (data.type === 'connectorsList') {
                if (Array.isArray(data.connectors)) connectorsListStore.set(data.connectors);
                connectorsMetaStore.set({
                    authRequired: Boolean(data.authRequired),
                    error: data.error || null,
                    loading: false
                });
                return;
            }

            if (data.type === 'connectorConnectUrl') {
                connectorConnectingStore.set({ app: data.app || '', url: data.url || null });
                return;
            }

            if (data.type === 'connectorActionResult') {
                if (data.action === 'connect' || data.action === 'cancel') {
                    connectorConnectingStore.set(null);
                }
                if (data.success) {
                    showToast($t('connectors.actionDone', { app: data.app || '' }));
                } else if (data.action !== 'cancel') {
                    showToast(`⚠️ ${$t('connectors.actionError', { error: data.output || '' })}`);
                }
                return;
            }

            if (data.type === 'systemStatus') {
                if (data.systemStatus) systemStatusStore.set(data.systemStatus);
                return;
            }

            if (data.type === 'planUpdate') {
                if (Array.isArray(data.planTasks)) planTasksStore.set(data.planTasks);
                return;
            }

            if (data.type === 'mcpServersList') {
                if (Array.isArray(data.servers)) mcpServersStore.set(data.servers);
                return;
            }

            if (data.type === 'mcpToggleResult') {
                if (Array.isArray(data.servers)) mcpServersStore.set(data.servers);
                if (!data.success && data.error) showToast(`⚠️ ${data.error}`);
                return;
            }

            if (data.type === 'contextEmpty') {
                showToast(`⚠️ ${$t('ctx.empty', { kind: `@${data.kind || 'context'}` })}`);
                return;
            }

            if (data.type === 'pluginActionResult') {
                if (data.success) showToast($t('plugins.actionDone', { name: data.name || '' }));
                else showToast(`⚠️ ${$t('plugins.actionError', { error: data.output || '' })}`);
                return;
            }

            if (data.type === 'skillContentLoaded') {
                if (data.skillPath) {
                    skillEditorContentStore.set({
                        skillPath: data.skillPath,
                        description: data.description || '',
                        body: data.body || '',
                        timestamp: Date.now()
                    });
                }
                return;
            }

            if (data.type === 'skillOperationResult') {
                if (!data.success && data.error) showToast(`⚠️ ${data.error}`);
                return;
            }

            if (data.type === 'goalSettingsSaved' && data.settings) {
                goalSettingsStore.set(data.settings);
                showToast($t('goal.settingsSaved'));
                return;
            }

            if (data.type === 'guardrailConfigSaved') {
                if (data.success && data.config) {
                    guardrailConfigStore.set(data.config);
                    showToast($t('goal.guardrailsSaved'));
                } else {
                    showToast(data.error || 'Failed to save config.yaml');
                }
                return;
            }

            if (data.type === 'memoryFilesLoaded' && Array.isArray(data.files)) {
                memoryFilesStore.set(data.files);
                return;
            }

            if (data.type === 'memoryFileSaved') {
                if (data.success && Array.isArray(data.files)) {
                    memoryFilesStore.set(data.files);
                    showToast($t('memory.saved'));
                } else {
                    showToast(data.error || 'Failed to save memory file');
                }
                return;
            }

            if (data.type === 'remoteControlSaved') {
                if (data.success && data.remoteControl) {
                    remoteControlStore.set(data.remoteControl);
                    showToast($t('remote.savedToast'));
                } else {
                    showToast(`⚠️ ${data.error || 'Failed to save remote settings'}`);
                }
                return;
            }

            if (data.type === 'remoteApproversSaved') {
                if (data.success) {
                    remoteControlStore.update((s) => ({
                        ...s,
                        approvers: data.approvers || [],
                        approversIsWildcard: Boolean(data.approversIsWildcard)
                    }));
                    showToast($t('remote.approversSaved'));
                } else {
                    showToast(`⚠️ ${data.error || 'Invalid approver IDs'}`);
                }
                return;
            }

            if (data.type === 'handoffResult') {
                if (data.success) showToast($t('remote.handoffQueued', { platform: data.platform || '' }));
                else showToast(`⚠️ ${data.error || 'Handoff failed'}`);
                return;
            }

            if (data.type === 'mirrorAlertResult') {
                if (data.success) showToast($t('remote.testAlertSent'));
                else showToast(`⚠️ ${data.error || 'Alert failed'}`);
                return;
            }

            if (data.type !== 'update') return;

            if (data.agentActivity) {
                $agentActivity = data.agentActivity;
                if (data.agentActivity.state === 'idle') $isStreaming = false;
            }
            if (data.activeTab) $activeTab = data.activeTab;
            if (data.connected !== undefined) $isConnected = data.connected;
            if (data.messages !== undefined) {
                $messages = data.messages;
                const lastMsg = data.messages[data.messages.length - 1];
                if (lastMsg && (lastMsg.role === 'assistant' || lastMsg.role === 'tool' || lastMsg.displayKind === 'failed_turn')) {
                    if (!$agentActivity || $agentActivity.state === 'idle') $isStreaming = false;
                }
            }
            if (data.sessionId !== undefined) $currentSessionId = data.sessionId;
            if (data.sessionTitle !== undefined) $sessionTitle = data.sessionTitle;
            if (data.tokenUsage !== undefined) $tokenUsage = data.tokenUsage;
            if (data.catalogSyncState !== undefined) catalogSyncStore.set(data.catalogSyncState);
            if (data.modelConfig !== undefined) {
                $modelConfigStore = data.modelConfig;
                if (data.modelConfig?.current?.reasoningEffort) {
                    $selectedReasoningEffort = data.modelConfig.current.reasoningEffort;
                }
            }
            if (data.sessions !== undefined) $sessionsList = data.sessions;
            if (data.skills !== undefined) $skillsList = data.skills;
            if (data.plugins !== undefined) $pluginsListStore = data.plugins;
            if (data.connectors !== undefined) $connectorsListStore = data.connectors;
            if (data.mcpServers !== undefined) mcpServersStore.set(data.mcpServers);
            if (data.planTasks !== undefined) planTasksStore.set(data.planTasks);
            if (data.systemStatus !== undefined) $systemStatusStore = data.systemStatus;
            if (data.goalSettings !== undefined) goalSettingsStore.set(data.goalSettings);
            if (data.guardrailConfig !== undefined) guardrailConfigStore.set(data.guardrailConfig);
            if (data.memoryFiles !== undefined) memoryFilesStore.set(data.memoryFiles);
            if (data.remoteControl !== undefined) remoteControlStore.set(data.remoteControl);
            if (data.config) {
                $autoApproveSetting = Boolean(data.config.autoApprove);
                if (data.config.autoSyncOnStartup !== undefined) $autoSyncOnStartupSetting = Boolean(data.config.autoSyncOnStartup);
                if (data.config.language) syncLocaleFromHost(data.config.language);
                $cwdSetting = data.config.cwd;
                if (data.config.version) $appVersion = data.config.version;
            }
        };

        window.addEventListener('message', handleMessage);
        window.addEventListener('click', handleOutsideClick);
        postToHost({ type: 'getModelConfig' });

        let overlayRO = null;
        if (typeof ResizeObserver !== 'undefined') {
            overlayRO = new ResizeObserver(() => syncOverlayPadding());
            if (topStackEl) overlayRO.observe(topStackEl);
            if (headerWrapEl) overlayRO.observe(headerWrapEl);
            if (composerDockEl) overlayRO.observe(composerDockEl);
        }
        syncOverlayPadding();

        return () => {
            window.removeEventListener('message', handleMessage);
            window.removeEventListener('click', handleOutsideClick);
            if (overlayRO) overlayRO.disconnect();
        };
    });

    function handleRunSetup() {
        postToHost({ type: 'runSetupTerminal' });
    }

    function handleCompressFromBanner() {
        openModal({
            icon: '🗜️',
            title: $t('modal.compressTitle'),
            message: $t('modal.compressMessage'),
            confirmLabel: $t('modal.compressConfirm'),
            cancelLabel: $t('modal.cancel'),
            onConfirm: () => {
                requestContextCompression();
                showToast($t('modal.compressingInProgress'));
            }
        });
    }
</script>

<div id="app-container" class="hermes-app-container flex-shell" lang={$locale} dir={$direction}>
    <!-- 1. Fixed Top Bar (40px, flex-none, opaque — zero floating clipping!) -->
    <div id="top-overlay-stack" class="top-shell-stack" bind:this={topStackEl}>
        <div bind:this={headerWrapEl} class="top-header-wrap">
            <HudNavbar />
        </div>

        <!-- 2. Inline Alert Slot (flex-none — strictly below header, never covers Active Model!) -->
        {#if !$isConnected && $activeTab === 'chat'}
            <div id="cli-disconnected-banner" class="cli-alert-banner top-stack-banner">
                <div class="alert-content">
                    <div class="alert-info">
                        <h4 class="alert-title"><Icon name="alert" size={14} /> <span>{$t('banner.title')}</span></h4>
                        <p class="alert-desc">{$t('banner.desc')}</p>
                    </div>
                    <div class="alert-actions">
                        <code class="alert-code" dir="ltr">hermes setup</code>
                        <button type="button" class="btn-banner-action" on:click={handleRunSetup}>
                            {$t('banner.action')}
                        </button>
                    </div>
                </div>
            </div>
        {/if}

        {#if $tokenUsage && $tokenUsage.percentUsed >= 75 && $activeTab === 'chat'}
            <div class="context-alert-banner top-stack-banner {$tokenUsage.percentUsed >= 85 ? 'critical' : 'warning'}">
                <div class="alert-content">
                    <Icon name="alert" size={14} />
                    <span>
                        {$t('banner.contextOverflowTitle')}:
                        <strong dir="ltr">{$tokenUsage.percentUsed}%</strong>
                        ({$t('banner.contextOverflowDesc')})
                    </span>
                </div>
                <button type="button" class="btn-compress-action" on:click={handleCompressFromBanner}>
                    <Icon name="compact" size={13} /> <span>{$t('banner.compressAction')}</span>
                </button>
            </div>
        {/if}

        <!-- 3. Run Plan Bar (flex-none, click-only, no protruding lip!) -->
        {#if $activeTab === 'chat'}
            <div class="top-tasks-wrap">
                <TasksActivityStrip
                    bind:this={tasksStripComp}
                    on:toggle={() => requestAnimationFrame(syncOverlayPadding)}
                    on:layoutChange={() => requestAnimationFrame(syncOverlayPadding)}
                />
            </div>
        {/if}
    </div>

    <!-- Lightweight Notification Tray Panel -->
    {#if $isNotifTrayOpen}
        <div
            id="notif-tray-panel"
            class="notif-tray-panel popover-surface"
            style="top: 46px;"
            role="region"
            aria-label={$t('notif.title')}
        >
            <div class="notif-tray-header">
                <span><Icon name="bell" size={13} /> {$t('notif.title')}</span>
                {#if $notificationsStore.length > 0}
                    <button type="button" class="notif-clear-btn" on:click={clearNotifications}>
                        {$t('notif.clearAll')}
                    </button>
                {/if}
            </div>
            {#if $notificationsStore.length === 0}
                <div class="notif-empty">{$t('notif.empty')}</div>
            {:else}
                <div class="notif-list">
                    {#each $notificationsStore as item (item.id)}
                        <div class="notif-item level-{item.level}">
                            <span class="notif-msg bidi-plaintext" dir="auto">{item.message}</span>
                            <button type="button" class="notif-dismiss-btn" aria-label={$t('notif.dismiss')} on:click={() => dismissNotification(item.id)}><Icon name="x" size={12} /></button>
                        </div>
                    {/each}
                </div>
            {/if}
        </div>
    {/if}

    <!-- Stacked subtle notification toast stack -->
    {#if $notificationsStore.length > 0 && !$isNotifTrayOpen}
        <div class="notif-toast-stack" style="top: 48px;" aria-live="polite">
            {#each $notificationsStore.slice(0, 2) as toast (toast.id)}
                <div class="notif-toast-card level-{toast.level}">
                    <span class="bidi-plaintext" dir="auto">{toast.message}</span>
                    <button type="button" class="notif-dismiss-btn" aria-label={$t('notif.dismiss')} on:click={() => dismissNotification(toast.id)}><Icon name="x" size={12} /></button>
                </div>
            {/each}
        </div>
    {/if}

    <!-- 4. Flex Main Panels (min-h-0 guarantees zero clipping behind header or composer!) -->
    <main id="tab-chat" class="tab-panel tab-chat-shell {$activeTab === 'chat' ? 'active' : ''}">
        {#if $messages.length === 0}
            <div id="messages-container" class="messages-container">
                <MissionHub />
            </div>
        {:else}
            <ChatTimeline topPadding={8} bottomPadding={12} />
        {/if}
        <div id="glass-composer-dock" class="composer-shell-dock" bind:this={composerDockEl}>
            <CommandCapsule />
        </div>
    </main>

    <!-- Management Panels (uniform clean scroll containers, zero header overlap!) -->
    <main id="tab-sessions" class="tab-panel tab-panel-padded {$activeTab === 'sessions' ? 'active' : ''}">
        <SessionsPanel />
    </main>
    <main id="tab-skills" class="tab-panel tab-panel-padded {$activeTab === 'skills' ? 'active' : ''}">
        <SkillsPanel />
    </main>
    <main id="tab-plugins" class="tab-panel tab-panel-padded {$activeTab === 'plugins' ? 'active' : ''}">
        <PluginsPanel />
    </main>
    <main id="tab-connectors" class="tab-panel tab-panel-padded {$activeTab === 'connectors' ? 'active' : ''}">
        <ConnectorsPanel />
    </main>
    <main id="tab-mcp" class="tab-panel tab-panel-padded {$activeTab === 'mcp' ? 'active' : ''}">
        <McpPanel />
    </main>
    <main id="tab-models" class="tab-panel tab-panel-padded {$activeTab === 'models' || $activeTab === 'settings' ? 'active' : ''}">
        <ModelsPanel />
    </main>

    <SketchModal />

    <!-- Confirmation Modal Overlay -->
    {#if $modalStore.open}
        <div class="modal-overlay" on:click|self={closeModal} role="presentation">
            <div class="modal-card obsidian-card" role="dialog" aria-modal="true" aria-label={$modalStore.title}>
                <div class="modal-header modal-header-split">
                    <div class="modal-header-left">
                        <span class="modal-icon">{$modalStore.icon || '⚠️'}</span>
                        <h4 class="modal-title">{$modalStore.title}</h4>
                    </div>
                    <button type="button" class="modal-close-btn" on:click={closeModal} aria-label={$t('modal.close')}>✕</button>
                </div>
                <div class="modal-body">
                    <p class="modal-message bidi-plaintext" dir="auto">{$modalStore.message}</p>
                    {#if $modalStore.callout}
                        <div class="modal-callout" dir="ltr">{$modalStore.callout}</div>
                    {/if}
                </div>
                <div class="modal-footer">
                    <button type="button" class="btn-modal-cancel" on:click={closeModal}>
                        {$modalStore.cancelLabel || $t('modal.cancel')}
                    </button>
                    <button
                        type="button"
                        class="btn-modal-confirm"
                        on:click={() => {
                            if ($modalStore.onConfirm) $modalStore.onConfirm();
                            closeModal();
                        }}
                    >
                        {$modalStore.confirmLabel || $t('modal.confirm')}
                    </button>
                </div>
            </div>
        </div>
    {/if}

    <!-- Blocking Modal STRICTLY for First-Ever Activation -->
    {#if $catalogSyncStore.syncing && $catalogSyncStore.blocking}
        <div class="sync-updating-overlay" role="dialog" aria-modal="true" aria-label={$t('sync.updatingTitle')}>
            <div class="sync-updating-card obsidian-card">
                <div class="sync-spinner-ring"></div>
                <h4 class="sync-updating-title">{$t('sync.updatingTitle')}</h4>
                <p class="sync-updating-stage bidi-plaintext" dir="auto">
                    {$catalogSyncStore.stageKey ? $t($catalogSyncStore.stageKey) : ($catalogSyncStore.stage || $t('sync.updatingSub'))}
                </p>
            </div>
        </div>
    {/if}
</div>
