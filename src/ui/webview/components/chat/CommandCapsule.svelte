<script>
    import { onMount, onDestroy } from 'svelte';
    import { 
        sendUserPrompt, 
        cancelStreaming, 
        isStreaming, 
        startNewSession, 
        clearMessages, 
        attachmentsStore, 
        addAttachment, 
        removeAttachment, 
        pickAttachment, 
        projectFoldersStore, 
        currentCwdStore, 
        setCwd, 
        requestProjectFolders,
        tokenUsage,
        requestContextCompression 
    } from '../../state/chatStore';
    import { modelConfigStore, selectedReasoningEffort } from '../../state/modelStore';
    import { activeTab, isConnected, postToHost, showToast, voiceTranscriptStore, goalModeStore, isSketchOpenStore, openModal } from '../../state/uiStore';
    import { attachFloatingPositioner, portal } from '../../utils/floatingPosition';
    import { tStore as t } from '../../i18n';
    import CommandPalette from './CommandPalette.svelte';
    import Icon from '../common/Icon.svelte';

    let inputText = '';
    let textareaElement;
    let isPaletteOpen = false;
    let isMentionOpen = false;
    let isFocused = false;
    let isCwdDropdownOpen = false;
    let isTelemetryHudOpen = false;
    let isActionDockOpen = false;
    let dockCloseTimer = null;
    let isDraggingOver = false;
    let isRecording = false;
    let recordingSeconds = 0;
    let recordingInterval = null;
    let streamingSeconds = 0;
    let streamingInterval = null;

    let plusBtnEl;
    let actionDockEl;
    let cwdBtnEl;
    let cwdMenuEl;
    let telemetryBtnEl;
    let telemetryMenuEl;
    let dockCleanup = null;
    let cwdCleanup = null;
    let telemetryCleanup = null;

    function syncPositioner(isOpen, el, anchor, prevCleanup, opts) {
        if (prevCleanup) prevCleanup();
        if (isOpen && el && anchor) {
            return attachFloatingPositioner(el, anchor, opts);
        }
        return null;
    }

    $: dockCleanup = syncPositioner(isActionDockOpen, actionDockEl, plusBtnEl, dockCleanup, { preferTop: true, align: 'start', padding: 8, gap: 8 });
    $: cwdCleanup = syncPositioner(isCwdDropdownOpen, cwdMenuEl, cwdBtnEl, cwdCleanup, { preferTop: true, align: 'start', padding: 8, gap: 8 });
    $: telemetryCleanup = syncPositioner(isTelemetryHudOpen, telemetryMenuEl, telemetryBtnEl, telemetryCleanup, { preferTop: true, align: 'start', padding: 8, gap: 8 });

    $: currentModelName = $modelConfigStore?.current?.model || 'nemotron-3-ultra';
    $: cleanModel = currentModelName.split('/').pop()?.replace(/:free$/i, '') || currentModelName;

    function formatTokens(num) {
        if (!num || num <= 0) return '0';
        if (num >= 1000000) return (num / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
        if (num >= 1000) return (num / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
        return String(num);
    }

    $: contextTotal = $tokenUsage?.contextUsed ?? 0;
    $: contextMax = $tokenUsage?.maxContext || 128000;
    $: contextRemaining = $tokenUsage?.contextRemaining ?? Math.max(0, contextMax - contextTotal);
    $: contextPercent = $tokenUsage?.percentUsed !== undefined ? $tokenUsage.percentUsed : (contextMax > 0 ? Math.min(100, Math.round((contextTotal / contextMax) * 1000) / 10) : 0);
    $: sessionTotalTokens = $tokenUsage?.sessionTotalTokens ?? (($tokenUsage?.sessionInputTokens ?? 0) + ($tokenUsage?.sessionOutputTokens ?? 0));
    $: contextHealth = contextPercent >= 85 ? 'critical' : (contextPercent >= 70 ? 'warning' : 'healthy');
    $: contextIconName = contextPercent >= 70 ? 'alert' : 'circle';
    $: reqUsed = $tokenUsage?.requestsUsed;
    $: reqLimit = $tokenUsage?.requestsLimit;
    $: reqRemaining = $tokenUsage?.requestsRemaining;
    $: sessionCalls = $tokenUsage?.apiCallCount || 0;
    $: todayCalls = $tokenUsage?.todayRequests || 0;
    $: cachedCount = $tokenUsage?.cachedTokens || 0;
    $: promptCount = $tokenUsage?.sessionInputTokens ?? $tokenUsage?.prompt ?? 0;
    $: completionCount = $tokenUsage?.sessionOutputTokens ?? $tokenUsage?.completion ?? 0;
    $: cacheHitPct = (cachedCount + promptCount) > 0 ? Math.round((cachedCount / (cachedCount + promptCount)) * 100) : 0;
    $: quotaWindows = Array.isArray($tokenUsage?.quotaWindows) ? $tokenUsage.quotaWindows : [];

    $: displayCwd = (() => {
        const raw = ($currentCwdStore || '').trim();
        if (!raw || raw === '${workspaceFolder}') return 'Workspace';
        return raw.replace(/\\/g, '/').split('/').filter(Boolean).pop() || 'Workspace';
    })();

    $: if ($isStreaming) {
        if (!streamingInterval) {
            streamingSeconds = 0;
            streamingInterval = setInterval(() => {
                streamingSeconds++;
            }, 1000);
        }
    } else {
        if (streamingInterval) {
            clearInterval(streamingInterval);
            streamingInterval = null;
            streamingSeconds = 0;
        }
    }

    // Automatically insert transcribed voice text into input prompt
    $: if ($voiceTranscriptStore) {
        const trText = $voiceTranscriptStore.text;
        if (trText) {
            if (inputText && inputText.trim()) {
                inputText = `${inputText.trim()} ${trText}`;
            } else {
                inputText = trText;
            }
            handleInput();
            voiceTranscriptStore.set(null);
        }
    }

    onMount(() => {
        requestProjectFolders();
        const closeMenus = (e) => {
            if (!e.target.closest('.capsule-cwd-pill') && !e.target.closest('.cwd-dropdown-menu')) {
                isCwdDropdownOpen = false;
            }
            if (!e.target.closest('#capsule-context-pill') && !e.target.closest('#telemetry-hud-window')) {
                isTelemetryHudOpen = false;
            }
            if (!e.target.closest('.capsule-dock-wrap') && !e.target.closest('#capsule-action-dock')) {
                isActionDockOpen = false;
            }
            if (!e.target.closest('#mention-popup') && !e.target.closest('#prompt-input')) {
                isMentionOpen = false;
            }
        };
        window.addEventListener('click', closeMenus);
        return () => window.removeEventListener('click', closeMenus);
    });

    onDestroy(() => {
        if (streamingInterval) clearInterval(streamingInterval);
        if (recordingInterval) clearInterval(recordingInterval);
        if (dockCloseTimer) clearTimeout(dockCloseTimer);
        if (dockCleanup) dockCleanup();
        if (cwdCleanup) cwdCleanup();
        if (telemetryCleanup) telemetryCleanup();
    });

    function triggerContextCollect(kind) {
        isActionDockOpen = false;
        isMentionOpen = false;
        postToHost({ type: 'collectContext', kind });
        showToast($t('ctx.collecting', { kind: `@${kind}` }));
    }

    function toggleGoalMode() {
        isActionDockOpen = false;
        goalModeStore.update((v) => !v);
        showToast($goalModeStore ? $t('goal.enabledToast') : $t('goal.disabledToast'));
    }

    function openSketchModal() {
        isActionDockOpen = false;
        isSketchOpenStore.set(true);
    }

    function handleDockKeydown(e) {
        if (!isActionDockOpen) return;
        if (e.key === 'Escape') {
            e.preventDefault();
            isActionDockOpen = false;
            plusBtnEl?.focus();
            return;
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const items = Array.from(actionDockEl?.querySelectorAll('[role="menuitem"]') || []);
            if (!items.length) return;
            const cur = items.indexOf(document.activeElement);
            const next = e.key === 'ArrowDown' ? (cur + 1) % items.length : (cur - 1 + items.length) % items.length;
            items[next]?.focus();
        }
    }

    let dockOpenedByHoverAt = 0;

    function openActionDock() {
        if (dockCloseTimer) {
            clearTimeout(dockCloseTimer);
            dockCloseTimer = null;
        }
        if (!isActionDockOpen) {
            dockOpenedByHoverAt = Date.now();
            isActionDockOpen = true;
        }
    }

    function scheduleCloseActionDock() {
        if (dockCloseTimer) clearTimeout(dockCloseTimer);
        dockCloseTimer = setTimeout(() => {
            isActionDockOpen = false;
        }, 220);
    }

    function toggleActionDock() {
        if (isActionDockOpen && Date.now() - dockOpenedByHoverAt < 280) {
            return;
        }
        isActionDockOpen = !isActionDockOpen;
    }

    function goTab(tab) {
        isActionDockOpen = false;
        $activeTab = tab;
        postToHost({ type: 'switchTab', tab });
    }

    function formatTimer(secs) {
        const mins = String(Math.floor(secs / 60)).padStart(2, '0');
        const s = String(secs % 60).padStart(2, '0');
        return `${mins}:${s}`;
    }

    function formatSize(bytes) {
        if (!bytes) return '';
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }

    function handleInput() {
        if (inputText.startsWith('/')) {
            isPaletteOpen = true;
            isMentionOpen = false;
        } else {
            isPaletteOpen = false;
            const trailingAt = /(?:^|\s)@$/.test(inputText);
            isMentionOpen = trailingAt;
        }

        if (textareaElement) {
            textareaElement.style.height = 'auto';
            textareaElement.style.height = `${Math.min(textareaElement.scrollHeight, 140)}px`;
        }
    }

    function handleKeyDown(e) {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            if ($isStreaming) {
                cancelStreaming();
            } else {
                submitPrompt();
            }
        } else if (e.key === 'Escape') {
            isPaletteOpen = false;
            isMentionOpen = false;
            isCwdDropdownOpen = false;
            isTelemetryHudOpen = false;
            isActionDockOpen = false;
        }
    }

    function handlePaste(e) {
        if (!e.clipboardData || !e.clipboardData.items) return;
        const items = e.clipboardData.items;
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            if (item.type.startsWith('image/')) {
                e.preventDefault();
                const blob = item.getAsFile();
                if (!blob) continue;
                const reader = new FileReader();
                reader.onload = () => {
                    const dataUrl = reader.result;
                    const base64 = String(dataUrl).split(',')[1];
                    addAttachment({
                        id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                        name: `screenshot-${new Date().toLocaleTimeString().replace(/:/g, '-')}.png`,
                        type: 'image',
                        mimeType: blob.type || 'image/png',
                        size: blob.size,
                        data: base64
                    });
                    showToast($t('toast.clipboardImage'));
                };
                reader.readAsDataURL(blob);
                break;
            }
        }
    }

    function handleDragOver(e) {
        e.preventDefault();
        isDraggingOver = true;
    }

    function handleDragLeave() {
        isDraggingOver = false;
    }

    function handleDrop(e) {
        e.preventDefault();
        isDraggingOver = false;
        if (!e.dataTransfer || !e.dataTransfer.files) return;
        const files = Array.from(e.dataTransfer.files);
        for (const file of files) {
            const isImg = file.type.startsWith('image/');
            const reader = new FileReader();
            reader.onload = () => {
                if (isImg) {
                    const base64 = String(reader.result).split(',')[1];
                    addAttachment({
                        id: `drop-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                        name: file.name,
                        type: 'image',
                        mimeType: file.type || 'image/png',
                        size: file.size,
                        data: base64
                    });
                } else {
                    addAttachment({
                        id: `drop-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                        name: file.name,
                        type: 'file',
                        size: file.size,
                        content: String(reader.result)
                    });
                }
                showToast($t('toast.fileAdded', { name: file.name }));
            };
            if (isImg) {
                reader.readAsDataURL(file);
            } else {
                reader.readAsText(file);
            }
        }
    }

    function toggleVoiceRecording() {
        if (isRecording) {
            stopVoiceRecording();
            return;
        }

        isRecording = true;
        recordingSeconds = 0;
        if (recordingInterval) clearInterval(recordingInterval);
        recordingInterval = setInterval(() => {
            recordingSeconds++;
            if (recordingSeconds >= 90) {
                stopVoiceRecording();
            }
        }, 1000);

        postToHost({ type: 'startVoiceRecording' });
        showToast($t('voice.recording'));
    }

    function stopVoiceRecording() {
        if (!isRecording) return;
        isRecording = false;
        if (recordingInterval) {
            clearInterval(recordingInterval);
            recordingInterval = null;
        }
        recordingSeconds = 0;
        postToHost({ type: 'stopVoiceRecording' });
        showToast($t('voice.processing'));
    }

    function submitPrompt() {
        if ((!inputText.trim() && $attachmentsStore.length === 0) || $isStreaming) return;
        const text = inputText.trim();
        // Warn gently (non-blocking) if active model isn't found in the loaded provider catalog
        const activeProv = ($modelConfigStore?.providers || []).find((p) => p.id === $modelConfigStore?.current?.provider);
        const curModel = $modelConfigStore?.current?.model || '';
        if (activeProv && Array.isArray(activeProv.models) && activeProv.models.length > 0 && curModel && !activeProv.models.some((m) => m.id === curModel)) {
            showToast(`⚠️ ${$t('chat.staleModelWarning', { model: cleanModel })}`);
        }
        inputText = '';
        if (textareaElement) {
            textareaElement.style.height = 'auto';
        }
        isPaletteOpen = false;
        isMentionOpen = false;
        sendUserPrompt(text, $attachmentsStore, $goalModeStore);
    }

    function handleActionClick() {
        if ($isStreaming) {
            cancelStreaming();
        } else {
            submitPrompt();
        }
    }

    function openModelPicker() {
        $activeTab = 'models';
    }

    function toggleCwdMenu(e) {
        if (e) {
            e.stopPropagation();
            e.preventDefault();
        }
        isCwdDropdownOpen = !isCwdDropdownOpen;
        if (isCwdDropdownOpen) {
            requestProjectFolders();
        }
    }

    function selectFolder(fPath) {
        setCwd(fPath);
        isCwdDropdownOpen = false;
        showToast($t('toast.cwdChanged'));
    }

    function handleNewChat() {
        startNewSession();
        showToast($t('toast.newChat'));
    }

    function handleClearChat() {
        openModal({
            icon: '🧹',
            title: $t('modal.confirmTitle'),
            message: $t('modal.clearChat'),
            confirmLabel: $t('modal.clearChatConfirm'),
            cancelLabel: $t('modal.cancel'),
            onConfirm: () => {
                clearMessages();
                showToast($t('modal.clearChatSuccess'));
            }
        });
    }

    function handleQuickCompress() {
        isTelemetryHudOpen = false;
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

    function toggleTelemetryHud(e) {
        if (e) e.stopPropagation();
        isTelemetryHudOpen = !isTelemetryHudOpen;
        if (isTelemetryHudOpen) {
            postToHost({ type: 'refreshUsage' });
        }
    }

    function handleRefreshTelemetry(e) {
        if (e) e.stopPropagation();
        postToHost({ type: 'refreshUsage' });
        showToast('🔄 ' + $t('hud.refreshTelemetry'));
    }
</script>

<div id="command-capsule-wrapper" class="command-capsule-wrapper floating-composer-dock">
    <CommandPalette isOpen={isPaletteOpen} on:close={() => isPaletteOpen = false} />

    {#if isMentionOpen}
        <div id="mention-popup" class="command-palette-popup mention-popup" role="menu" tabindex="-1">
            <div class="popup-header">
                <span class="popup-title">{$t('ctx.title')}</span>
                <button type="button" class="popup-close-hint" on:click={() => (isMentionOpen = false)}>{$t('palette.close')}</button>
            </div>
            <div class="popup-items">
                <button type="button" role="menuitem" class="popup-item" on:click={() => triggerContextCollect('file')}>
                    <span class="cmd-name">@file</span>
                    <span class="cmd-desc">{$t('ctx.fileDesc')}</span>
                    <span class="cmd-key">↵</span>
                </button>
                <button type="button" role="menuitem" class="popup-item" on:click={() => triggerContextCollect('selection')}>
                    <span class="cmd-name">@selection</span>
                    <span class="cmd-desc">{$t('ctx.selectionDesc')}</span>
                    <span class="cmd-key">↵</span>
                </button>
                <button type="button" role="menuitem" class="popup-item" on:click={() => triggerContextCollect('problems')}>
                    <span class="cmd-name">@problems</span>
                    <span class="cmd-desc">{$t('ctx.problemsDesc')}</span>
                    <span class="cmd-key">↵</span>
                </button>
                <button type="button" role="menuitem" class="popup-item" on:click={() => triggerContextCollect('git')}>
                    <span class="cmd-name">@git</span>
                    <span class="cmd-desc">{$t('ctx.gitDesc')}</span>
                    <span class="cmd-key">↵</span>
                </button>
            </div>
        </div>
    {/if}

    {#if isTelemetryHudOpen}
        <div
            id="telemetry-hud-window"
            use:portal
            bind:this={telemetryMenuEl}
            class="telemetry-hud-window"
            role="dialog"
            aria-label={$t('hud.title')}
        >
            <div class="telemetry-hud-header">
                <div class="telemetry-hud-title">
                    <Icon name={contextIconName} size={14} />
                    <span>{$t('hud.title')}</span>
                </div>
                <div class="telemetry-hud-actions">
                    <button type="button" class="telemetry-mini-btn" on:click={handleRefreshTelemetry}>
                        <Icon name="refresh" size={12} /> {$t('hud.refreshTelemetry')}
                    </button>
                    <button type="button" class="telemetry-mini-btn" on:click={() => isTelemetryHudOpen = false} aria-label={$t('modal.close')}><Icon name="x" size={12} /></button>
                </div>
            </div>

            <div class="telemetry-section">
                <div class="telemetry-section-label">
                    <span>{$t('hud.contextWindow')} (<bdi>{$tokenUsage?.ceilingSource || 'Dynamic'}</bdi>)</span>
                    <span dir="ltr">{contextPercent}%</span>
                </div>
                <div class="telemetry-bar-track">
                    <div class="telemetry-bar-fill {contextHealth}" style="width: {Math.min(100, contextPercent)}%;"></div>
                </div>
                <div class="telemetry-stats-grid">
                    <div class="telemetry-stat-box">
                        <span class="telemetry-stat-k">{$t('hud.used')}</span>
                        <span class="telemetry-stat-v" dir="ltr">{contextTotal.toLocaleString()}</span>
                    </div>
                    <div class="telemetry-stat-box">
                        <span class="telemetry-stat-k">{$t('hud.remaining')}</span>
                        <span class="telemetry-stat-v" dir="ltr">{contextRemaining.toLocaleString()}</span>
                    </div>
                    <div class="telemetry-stat-box three-col">
                        <span class="telemetry-stat-k">{$t('hud.capacity')}</span>
                        <span class="telemetry-stat-v" dir="ltr">{contextMax.toLocaleString()} tokens</span>
                    </div>
                </div>
            </div>

            <div class="telemetry-section">
                <div class="telemetry-section-label">
                    <span>{$t('hud.tokensBreakdown')}</span>
                    <button type="button" class="telemetry-mini-btn" on:click={handleQuickCompress}>
                        <Icon name="compact" size={12} /> {$t('banner.compressAction')}
                    </button>
                </div>
                <div class="telemetry-stats-grid">
                    <div class="telemetry-stat-box three-col">
                        <span class="telemetry-stat-k">{$t('hud.sessionCumulative')}</span>
                        <span class="telemetry-stat-v tabular" dir="ltr">{sessionTotalTokens.toLocaleString()}</span>
                    </div>
                    <div class="telemetry-stat-box">
                        <span class="telemetry-stat-k">{$t('hud.prompt')}</span>
                        <span class="telemetry-stat-v tabular" dir="ltr">{promptCount.toLocaleString()}</span>
                    </div>
                    <div class="telemetry-stat-box">
                        <span class="telemetry-stat-k">{$t('hud.output')}</span>
                        <span class="telemetry-stat-v tabular" dir="ltr">{completionCount.toLocaleString()}</span>
                    </div>
                    <div class="telemetry-stat-box">
                        <span class="telemetry-stat-k">{$t('hud.cached')} ({cacheHitPct}%)</span>
                        <span class="telemetry-stat-v" dir="ltr">{cachedCount.toLocaleString()}</span>
                    </div>
                    <div class="telemetry-stat-box">
                        <span class="telemetry-stat-k">{$t('hud.reasoning')}</span>
                        <span class="telemetry-stat-v" dir="ltr">{($tokenUsage?.reasoningTokens || 0).toLocaleString()}</span>
                    </div>
                </div>
            </div>

            <div class="telemetry-section">
                <div class="telemetry-section-label">
                    <span>{$t('hud.requestsQuota')}</span>
                    {#if $tokenUsage?.quotaPlan}
                        <span><bdi>{$tokenUsage.quotaPlan}</bdi></span>
                    {/if}
                </div>
                <div class="telemetry-stats-grid">
                    <div class="telemetry-stat-box">
                        <span class="telemetry-stat-k">{$t('hud.sessionCalls')}</span>
                        <span class="telemetry-stat-v" dir="ltr">{sessionCalls}</span>
                    </div>
                    <div class="telemetry-stat-box">
                        <span class="telemetry-stat-k">{$t('hud.todayCalls')}</span>
                        <span class="telemetry-stat-v" dir="ltr">{todayCalls}</span>
                    </div>
                    {#if reqLimit !== null && reqLimit !== undefined}
                        {@const qPct = reqLimit > 0 ? Math.min(100, Math.round(((reqUsed || 0) / reqLimit) * 100)) : 0}
                        <div class="telemetry-stat-box three-col">
                            <span class="telemetry-stat-k">{$t('hud.dailyQuota')}</span>
                            <span class="telemetry-stat-v" dir="ltr">{reqUsed ?? 0} / {reqRemaining ?? Math.max(0, reqLimit - (reqUsed || 0))} / {reqLimit} ({qPct}%)</span>
                        </div>
                    {/if}
                    {#if $tokenUsage?.creditsRemaining !== null && $tokenUsage?.creditsRemaining !== undefined}
                        <div class="telemetry-stat-box three-col">
                            <span class="telemetry-stat-k">{$t('hud.credits')}</span>
                            <span class="telemetry-stat-v" dir="ltr">${Number($tokenUsage.creditsRemaining).toFixed(4)}</span>
                        </div>
                    {/if}
                    {#each quotaWindows as qw}
                        <div class="telemetry-stat-box three-col">
                            <span class="telemetry-stat-k"><bdi>{qw.label}</bdi></span>
                            <span class="telemetry-stat-v">{$t('hud.windowUsed', { used: qw.usedPercent, remaining: qw.remainingPercent })}</span>
                        </div>
                    {/each}
                </div>
            </div>
        </div>
    {/if}

    <div 
        class="command-capsule {isFocused ? 'focused' : ''} {isPaletteOpen ? 'command-mode' : ''} {isDraggingOver ? 'drag-over' : ''}" 
        id="command-capsule"
        role="region"
        aria-label="Command Capsule"
        on:dragover={handleDragOver}
        on:dragleave={handleDragLeave}
        on:drop={handleDrop}
    >
        <!-- Attachments Preview Row -->
        {#if $attachmentsStore.length > 0}
            <div class="capsule-attachments-bar">
                {#each $attachmentsStore as att (att.id)}
                    <div class="capsule-attachment-chip">
                        {#if att.type === 'image'}
                            {#if att.data}
                                <img src="data:{att.mimeType || 'image/png'};base64,{att.data}" alt={att.name} class="chip-thumb" />
                            {:else}
                                <span>🖼️</span>
                            {/if}
                        {:else if (att.mimeType && att.mimeType.startsWith('audio')) || att.name.endsWith('.wav')}
                            <span>🎙️</span>
                        {:else}
                            <span>📄</span>
                        {/if}
                        <span class="chip-name" title={att.name}>{att.name}</span>
                        {#if att.size}
                            <span class="chip-size">{formatSize(att.size)}</span>
                        {/if}
                        <button type="button" class="chip-remove-btn" on:click={() => removeAttachment(att.id)} title={$t('composer.removeAttachment')}>✕</button>
                    </div>
                {/each}
            </div>
        {/if}

        <!-- Input Row -->
        <div class="capsule-input-row">
            <button 
                type="button" 
                class="capsule-slash-tag" 
                id="btn-trigger-slash" 
                title={$t('composer.slashTitle')}
                on:click={() => isPaletteOpen = !isPaletteOpen}
            >/</button>

            <textarea
                id="prompt-input"
                dir="auto"
                bind:this={textareaElement}
                bind:value={inputText}
                on:input={handleInput}
                on:keydown={handleKeyDown}
                on:paste={handlePaste}
                on:focus={() => isFocused = true}
                on:blur={() => isFocused = false}
                placeholder={$isStreaming ? $t('composer.placeholderStreaming') : $t('composer.placeholder')}
                rows="2"
            ></textarea>

            <span class="capsule-hint" id="capsule-hint">{$t('composer.hint')}</span>
        </div>

        <!-- Controls Row -->
        <div class="capsule-controls-row">
            <div class="capsule-left-tools">
                <!-- Model Switcher Pill -->
                <button 
                    type="button" 
                    class="capsule-model-pill chrome-pill"
                    id="capsule-model-pill"
                    dir="ltr"
                    title={$t('composer.selectModel')}
                    on:click={openModelPicker}
                >
                    <span class="model-pill-name" id="capsule-model-name"><bdi>{cleanModel}</bdi></span>
                    <Icon name="chevronDown" size={11} />
                </button>

                <!-- Reasoning Effort Pill -->
                <button
                    type="button"
                    class="capsule-model-pill chrome-pill capsule-reasoning-pill"
                    id="capsule-reasoning-pill"
                    dir="ltr"
                    title={$t('composer.reasoningTitle', { effort: $selectedReasoningEffort || 'high' })}
                    on:click={openModelPicker}
                >
                    <span class="model-pill-name" id="capsule-reasoning-name"><bdi>{$selectedReasoningEffort || 'high'}</bdi></span>
                </button>

                <!-- Always-Visible Context Window, Tokens & Requests HUD Pill -->
                <button 
                    type="button" 
                    bind:this={telemetryBtnEl}
                    class="capsule-model-pill chrome-pill capsule-context-pill {contextHealth}" 
                    id="capsule-context-pill" 
                    title={$t('composer.contextTitle', { used: formatTokens(contextTotal), remaining: formatTokens(contextRemaining), max: formatTokens(contextMax), pct: contextPercent })}
                    on:click|stopPropagation={toggleTelemetryHud}
                >
                    <Icon name={contextIconName} size={11} />
                    <span class="model-pill-name context-pill-text tabular" dir="ltr">
                        {formatTokens(contextTotal)}/{formatTokens(contextMax)} ({contextPercent}%)
                        {#if reqLimit !== null && reqLimit !== undefined}
                            · {reqUsed ?? 0}/{reqLimit}
                        {:else if sessionCalls > 0 || todayCalls > 0}
                            · {sessionCalls} {$t('hud.reqsShort')}
                        {/if}
                    </span>
                </button>
                {#if contextPercent >= 70}
                    <button
                        type="button"
                        class="capsule-model-pill capsule-context-pill {contextHealth} compress-action-tag"
                        title={$t('composer.compressTitle')}
                        aria-label={$t('composer.compressTitle')}
                        on:click={handleQuickCompress}
                    ><Icon name="compact" size={12} /></button>
                {/if}

                <!-- Visual CWD Selector Chip -->
                <div style="position: relative; display: inline-flex; flex-shrink: 0;">
                    <button 
                        type="button" 
                        bind:this={cwdBtnEl}
                        class="capsule-cwd-pill chrome-pill"
                        id="capsule-cwd-pill"
                        dir="ltr"
                        title={$t('composer.cwdTitle')}
                        on:click|stopPropagation={toggleCwdMenu}
                    >
                        <Icon name="folder" size={12} />
                        <span class="cwd-name"><bdi>{displayCwd}</bdi></span>
                        <Icon name="chevronDown" size={11} />
                    </button>

                    {#if isCwdDropdownOpen}
                        <div use:portal bind:this={cwdMenuEl} class="cwd-dropdown-menu" role="menu" tabindex="-1" on:click|stopPropagation on:keydown|stopPropagation>
                            {#if $projectFoldersStore.length === 0}
                                <div style="padding: 8px 10px; font-size: 11px; color: var(--hermes-text-muted);">
                                    {$t('composer.loadingFolders')}
                                </div>
                            {:else}
                                {#each $projectFoldersStore as folder}
                                    <button 
                                        type="button" 
                                        class="cwd-dropdown-item {$currentCwdStore === folder.path ? 'active' : ''}"
                                        on:click={() => selectFolder(folder.path)}
                                    >
                                        <span>{folder.isRoot ? '🏠' : '📁'}</span>
                                        <span><bdi>{folder.name}</bdi></span>
                                        {#if $currentCwdStore === folder.path}
                                            <span style="margin-inline-start: auto; color: var(--hermes-gold);">✓</span>
                                        {/if}
                                    </button>
                                {/each}
                            {/if}
                        </div>
                    {/if}
                </div>
            </div>

            <div class="capsule-right-tools">
                <!-- Purple Neon Hover Action Dock (+) — clamped via floatingPosition.ts -->
                <div
                    class="capsule-dock-wrap"
                    role="group"
                    aria-label={$t('dock.title')}
                    on:mouseenter={openActionDock}
                    on:mouseleave={scheduleCloseActionDock}
                >
                    <button
                        type="button"
                        bind:this={plusBtnEl}
                        class="capsule-tool-btn capsule-plus-neon {isActionDockOpen ? 'open' : ''}"
                        id="btn-capsule-attach"
                        aria-expanded={isActionDockOpen}
                        aria-controls="capsule-action-dock"
                        title={$t('dock.openMenu')}
                        on:click|stopPropagation={toggleActionDock}
                        on:keydown={handleDockKeydown}
                    >
                        <span class="plus-glyph">＋</span>
                    </button>

                    {#if isActionDockOpen}
                        <div
                            id="capsule-action-dock"
                            use:portal
                            bind:this={actionDockEl}
                            class="capsule-action-dock"
                            role="menu"
                            tabindex="-1"
                            aria-label={$t('dock.title')}
                            on:mouseenter={openActionDock}
                            on:mouseleave={scheduleCloseActionDock}
                            on:keydown={handleDockKeydown}
                        >
                            <div class="dock-header">{$t('dock.title')}</div>
                            <button type="button" role="menuitem" class="dock-item" style="--stagger: 0ms;" on:click={toggleGoalMode}>
                                <span class="dock-icon">🚀</span>
                                <span class="dock-label">{$t('dock.goal')}</span>
                                <span class="dock-tag {$goalModeStore ? 'on' : ''}">{$goalModeStore ? 'ON' : 'OFF'}</span>
                            </button>
                            <button type="button" role="menuitem" class="dock-item" style="--stagger: 24ms;" on:click={openSketchModal}>
                                <span class="dock-icon">🎨</span>
                                <span class="dock-label">{$t('dock.sketch')}</span>
                            </button>
                            <button type="button" role="menuitem" class="dock-item" style="--stagger: 48ms;" on:click={() => triggerContextCollect('file')}>
                                <span class="dock-icon">📄</span>
                                <span class="dock-label">@file</span>
                            </button>
                            <button type="button" role="menuitem" class="dock-item" style="--stagger: 72ms;" on:click={() => triggerContextCollect('selection')}>
                                <span class="dock-icon">💻</span>
                                <span class="dock-label">@selection</span>
                            </button>
                            <button type="button" role="menuitem" class="dock-item" style="--stagger: 96ms;" on:click={() => triggerContextCollect('problems')}>
                                <span class="dock-icon">🩺</span>
                                <span class="dock-label">@problems</span>
                            </button>
                            <button type="button" role="menuitem" class="dock-item" style="--stagger: 120ms;" on:click={() => triggerContextCollect('git')}>
                                <span class="dock-icon">🌿</span>
                                <span class="dock-label">@git diff</span>
                            </button>
                            <div class="dock-divider"></div>
                            <button type="button" role="menuitem" class="dock-item" style="--stagger: 144ms;" on:click={() => { isActionDockOpen = false; pickAttachment(); }}>
                                <span class="dock-icon">📎</span>
                                <span class="dock-label">{$t('dock.attach')}</span>
                            </button>
                            <button type="button" role="menuitem" class="dock-item" style="--stagger: 168ms;" on:click={() => { isActionDockOpen = false; toggleVoiceRecording(); }}>
                                <span class="dock-icon">🎙️</span>
                                <span class="dock-label">{$t('dock.voice')}</span>
                            </button>
                            <button type="button" role="menuitem" class="dock-item" style="--stagger: 192ms;" on:click={() => goTab('skills')}>
                                <span class="dock-icon">⚡</span>
                                <span class="dock-label">{$t('dock.skills')}</span>
                            </button>
                            <button type="button" role="menuitem" class="dock-item" style="--stagger: 216ms;" on:click={() => goTab('plugins')}>
                                <span class="dock-icon">🧩</span>
                                <span class="dock-label">{$t('dock.plugins')}</span>
                            </button>
                            <button type="button" role="menuitem" class="dock-item" style="--stagger: 240ms;" on:click={() => goTab('connectors')}>
                                <span class="dock-icon">🔌</span>
                                <span class="dock-label">{$t('dock.connectors')}</span>
                            </button>
                            <button type="button" role="menuitem" class="dock-item" style="--stagger: 264ms;" on:click={() => goTab('mcp')}>
                                <span class="dock-icon">🛰️</span>
                                <span class="dock-label">{$t('dock.mcp')}</span>
                            </button>
                            <div class="dock-divider"></div>
                            <button type="button" role="menuitem" class="dock-item" style="--stagger: 288ms;" on:click={() => { isActionDockOpen = false; handleNewChat(); }}>
                                <span class="dock-icon">💬</span>
                                <span class="dock-label">{$t('dock.newChat')}</span>
                            </button>
                            <button type="button" role="menuitem" class="dock-item dock-item-danger" style="--stagger: 312ms;" on:click={() => { isActionDockOpen = false; handleClearChat(); }}>
                                <span class="dock-icon">🧹</span>
                                <span class="dock-label">{$t('dock.clearChat')}</span>
                            </button>
                        </div>
                    {/if}
                </div>

                <!-- Show recording indicator inline ONLY while actively recording -->
                {#if isRecording}
                    <div class="voice-recording-pill">
                        <span class="recording-dot"></span>
                        <span>{formatTimer(recordingSeconds)}</span>
                        <button type="button" on:click={stopVoiceRecording} style="background:none; border:none; color:#ef4444; cursor:pointer;" title={$t('composer.stopRecTitle')}>■</button>
                    </div>
                {/if}

                {#if $isStreaming}
                    <span class="capsule-timer" id="capsule-timer">{formatTimer(streamingSeconds)}</span>
                {/if}
                <button
                    type="button"
                    class="capsule-action-btn accent-primary-btn {$isStreaming ? 'streaming' : ''}"
                    id="btn-capsule-action"
                    title={$isStreaming ? $t('composer.stop') : $t('composer.send')}
                    on:click={handleActionClick}
                >
                    <Icon name={$isStreaming ? 'stop' : 'send'} size={13} />
                </button>
            </div>
        </div>
    </div>
</div>
