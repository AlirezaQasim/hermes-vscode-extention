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
        toastStore,
        showToast,
        voiceTranscriptStore,
        catalogSyncStore,
        pluginsListStore,
        systemStatusStore,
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
    import MissionHub from './chat/MissionHub.svelte';
    import ChatTimeline from './chat/ChatTimeline.svelte';
    import CommandCapsule from './chat/CommandCapsule.svelte';
    import SessionsPanel from './panels/SessionsPanel.svelte';
    import SkillsPanel from './panels/SkillsPanel.svelte';
    import PluginsPanel from './panels/PluginsPanel.svelte';
    import ModelsPanel from './panels/ModelsPanel.svelte';

    let lastHostLanguage = null;

    function syncLocaleFromHost(hostLang) {
        if (hostLang !== 'fa' && hostLang !== 'en') return;
        const stored = typeof localStorage !== 'undefined' ? localStorage.getItem('hermes_locale') : null;
        if (!stored || (lastHostLanguage !== null && lastHostLanguage !== hostLang)) {
            $locale = hostLang;
        }
        lastHostLanguage = hostLang;
    }

    onMount(() => {
        const handleMessage = (event) => {
            const data = event.data;
            if (!data) return;

            // Fast-path for live millisecond token streaming
            if (data.type === 'streamChunk') {
                $isStreaming = true;
                if (data.agentActivity) {
                    $agentActivity = data.agentActivity;
                    if (data.agentActivity.state === 'idle') {
                        $isStreaming = false;
                    }
                }
                messages.update((list) => {
                    let lastMsg = list[list.length - 1];
                    if (!lastMsg || lastMsg.role !== 'assistant') {
                        lastMsg = {
                            id: `msg-${Date.now()}`,
                            role: 'assistant',
                            content: '',
                            thinking: '',
                            timestamp: new Date()
                        };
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

            // Real-time tool execution / skill creation
            if (data.type === 'toolCall') {
                $isStreaming = true;
                if (data.agentActivity) {
                    $agentActivity = data.agentActivity;
                    if (data.agentActivity.state === 'idle') {
                        $isStreaming = false;
                    }
                }
                messages.update((list) => {
                    let lastMsg = list[list.length - 1];
                    if (!lastMsg || lastMsg.role !== 'assistant') {
                        lastMsg = {
                            id: `msg-${Date.now()}`,
                            role: 'assistant',
                            content: '',
                            thinking: '',
                            toolCalls: [],
                            timestamp: new Date()
                        };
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
                    if (data.agentActivity.state === 'idle') {
                        $isStreaming = false;
                    }
                }
                messages.update((list) => {
                    let lastMsg = list[list.length - 1];
                    if (lastMsg && lastMsg.toolCalls) {
                        const tc = lastMsg.toolCalls.find((item) => item.id === data.update.id);
                        if (tc) {
                            tc.status = data.update.status || 'done';
                            tc.result = data.update.result;
                            tc.error = data.update.error;
                        }
                    }
                    return list;
                });
                return;
            }

            if (data.type === 'turnComplete') {
                $isStreaming = false;
                if (data.agentActivity) {
                    $agentActivity = data.agentActivity;
                    if (data.agentActivity.state === 'idle') {
                        $isStreaming = false;
                    }
                } else {
                    $agentActivity = { state: 'idle', label: 'Local CLI' };
                }
                return;
            }

            if (data.type === 'attachmentsSelected') {
                if (data.attachments && Array.isArray(data.attachments)) {
                    attachmentsStore.update(list => [...list, ...data.attachments]);
                }
                return;
            }

            if (data.type === 'projectFolders') {
                if (data.folders) {
                    projectFoldersStore.set(data.folders);
                }
                if (data.currentCwd) {
                    currentCwdStore.set(data.currentCwd);
                }
                return;
            }

            if (data.type === 'chatCleared') {
                messages.set([]);
                attachmentsStore.set([]);
                isStreaming.set(false);
                if (data.sessionId) {
                    currentSessionId.set(data.sessionId);
                }
                showToast($t('modal.clearChatSuccess'));
                return;
            }

            if (data.type === 'contextCompressed') {
                if (data.success) {
                    showToast($t('modal.compressSuccess'));
                } else {
                    showToast(`⚠️ ${data.error || $t('modal.compressError')}`);
                }
                return;
            }

            if (data.type === 'voiceRecordingState') {
                if (data.state === 'recording') {
                    showToast(`🎙️ ${$t('voice.recording')}`);
                } else if (data.state === 'processing') {
                    showToast(`⏳ ${$t('voice.processing')}`);
                } else if (data.state === 'error') {
                    showToast(`⚠️ ${data.error || $t('voice.error')}`);
                }
                return;
            }

            if (data.type === 'voiceAttachmentResult') {
                if (data.attachment) {
                    addAttachment(data.attachment);
                    showToast(`🎙️ ${$t('voice.attached')}`);
                    if (data.warning) {
                        setTimeout(() => showToast(data.warning), 1500);
                    }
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
                if (data.catalogSyncState) {
                    catalogSyncStore.set(data.catalogSyncState);
                }
                return;
            }

            if (data.type === 'pluginsList') {
                if (Array.isArray(data.plugins)) {
                    pluginsListStore.set(data.plugins);
                }
                if (data.catalogError) {
                    showToast(`⚠️ ${$t('plugins.catalogError')}`);
                }
                return;
            }

            if (data.type === 'systemStatus') {
                if (data.systemStatus) {
                    systemStatusStore.set(data.systemStatus);
                }
                return;
            }

            if (data.type === 'pluginActionResult') {
                if (data.success) {
                    showToast($t('plugins.actionDone', { name: data.name || '' }));
                } else {
                    showToast(`⚠️ ${$t('plugins.actionError', { error: data.output || '' })}`);
                }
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
                if (!data.success && data.error) {
                    showToast(`⚠️ ${data.error}`);
                }
                return;
            }

            if (data.type !== 'update') return;

            if (data.agentActivity) {
                $agentActivity = data.agentActivity;
                if (data.agentActivity.state === 'idle') {
                    $isStreaming = false;
                }
            }
            if (data.activeTab) $activeTab = data.activeTab;
            if (data.connected !== undefined) $isConnected = data.connected;
            if (data.messages !== undefined) {
                $messages = data.messages;
                const lastMsg = data.messages[data.messages.length - 1];
                if (lastMsg && (lastMsg.role === 'assistant' || lastMsg.role === 'tool' || lastMsg.displayKind === 'failed_turn')) {
                    if (!$agentActivity || $agentActivity.state === 'idle') {
                        $isStreaming = false;
                    }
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
            if (data.systemStatus !== undefined) $systemStatusStore = data.systemStatus;
            if (data.config) {
                $autoApproveSetting = Boolean(data.config.autoApprove);
                if (data.config.autoSyncOnStartup !== undefined) {
                    $autoSyncOnStartupSetting = Boolean(data.config.autoSyncOnStartup);
                }
                if (data.config.language) {
                    syncLocaleFromHost(data.config.language);
                }
                $cwdSetting = data.config.cwd;
                if (data.config.version) $appVersion = data.config.version;
            }
        };

        window.addEventListener('message', handleMessage);

        // Request cached config/data immediately (host decides first-activation blocking vs background capsule sync)
        postToHost({ type: 'getModelConfig' });

        return () => {
            window.removeEventListener('message', handleMessage);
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

<div id="app-container" lang={$locale} dir={$direction}>
    <!-- Top Floating HUD Capsule Navbar -->
    <HudNavbar />

    <!-- Disconnected Alert Banner -->
    {#if !$isConnected && $activeTab === 'chat'}
        <div id="cli-disconnected-banner" class="cli-alert-banner">
            <div class="alert-content">
                <div class="alert-info">
                    <h4 class="alert-title">{$t('banner.title')}</h4>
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

    <!-- Context Overflow Alert Banner -->
    {#if $tokenUsage && $tokenUsage.percentUsed >= 75 && $activeTab === 'chat'}
        <div class="context-alert-banner {$tokenUsage.percentUsed >= 85 ? 'critical' : 'warning'}">
            <div class="alert-content">
                <span>{$tokenUsage.percentUsed >= 85 ? '🚨' : '⚠️'}</span>
                <span>
                    {$t('banner.contextOverflowTitle')}:
                    <strong dir="ltr">{$tokenUsage.percentUsed}%</strong>
                    ({$t('banner.contextOverflowDesc')})
                </span>
            </div>
            <button type="button" class="btn-compress-action" on:click={handleCompressFromBanner}>
                🗜️ {$t('banner.compressAction')}
            </button>
        </div>
    {/if}

    <!-- Tab 1: Chat View -->
    <main id="tab-chat" class="tab-panel {$activeTab === 'chat' ? 'active' : ''}">
        {#if $messages.length === 0}
            <div id="messages-container" class="messages-container">
                <MissionHub />
            </div>
        {:else}
            <ChatTimeline />
        {/if}
        <CommandCapsule />
    </main>

    <!-- Tab 2: Sessions Panel -->
    <main id="tab-sessions" class="tab-panel {$activeTab === 'sessions' ? 'active' : ''}">
        <SessionsPanel />
    </main>

    <!-- Tab 3: Skills Panel -->
    <main id="tab-skills" class="tab-panel {$activeTab === 'skills' ? 'active' : ''}">
        <SkillsPanel />
    </main>

    <!-- Tab 4: Plugins Panel -->
    <main id="tab-plugins" class="tab-panel {$activeTab === 'plugins' ? 'active' : ''}">
        <PluginsPanel />
    </main>

    <!-- Tab 5: Models & Settings Panel -->
    <main id="tab-models" class="tab-panel {$activeTab === 'models' || $activeTab === 'settings' ? 'active' : ''}">
        <ModelsPanel />
    </main>

    <!-- Confirmation Modal Overlay (UX Movement standard anatomy: header + close X / body / explicit footer) -->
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

    <!-- Floating Toast Notification -->
    {#if $toastStore}
        <div class="toast-notification bidi-plaintext" dir="auto">
            {$toastStore}
        </div>
    {/if}

    <!-- Blocking Modal STRICTLY for First-Ever Activation after Install/Enable -->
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
