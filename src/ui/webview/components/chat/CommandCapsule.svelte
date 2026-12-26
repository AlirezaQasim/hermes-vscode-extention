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
    import { activeTab, isConnected, postToHost, showToast, voiceTranscriptStore, appVersion, openModal } from '../../state/uiStore';
    import { tStore as t } from '../../i18n';
    import CommandPalette from './CommandPalette.svelte';

    let inputText = '';
    let textareaElement;
    let isPaletteOpen = false;
    let isFocused = false;
    let isCwdDropdownOpen = false;
    let isTelemetryHudOpen = false;
    let isActionDockOpen = false;
    let dockCloseTimer = null;
    let isDraggingOver = false;
    let isRecording = false;
    let recordingSeconds = 0;
    let recordingInterval = null;
    let mediaRecorder = null;
    let audioChunks = [];
    let streamingSeconds = 0;
    let streamingInterval = null;

    $: currentModelName = $modelConfigStore?.current?.model || 'nemotron-3-ultra';
    $: cleanModel = currentModelName.split('/').pop()?.replace(/:free$/i, '') || currentModelName;

    function formatTokens(num) {
        if (!num || num <= 0) return '0';
        if (num >= 1000000) return (num / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
        if (num >= 1000) return (num / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
        return String(num);
    }

    $: contextTotal = $tokenUsage?.contextUsed ?? $tokenUsage?.total ?? 0;
    $: contextMax = $tokenUsage?.maxContext || 128000;
    $: contextRemaining = $tokenUsage?.contextRemaining ?? Math.max(0, contextMax - contextTotal);
    $: contextPercent = $tokenUsage?.percentUsed !== undefined ? $tokenUsage.percentUsed : (contextMax > 0 ? Math.min(100, Math.round((contextTotal / contextMax) * 1000) / 10) : 0);
    $: contextHealth = contextPercent >= 85 ? 'critical' : (contextPercent >= 70 ? 'warning' : 'healthy');
    $: contextIcon = contextPercent >= 85 ? '🚨' : (contextPercent >= 70 ? '⚠️' : '⚡');
    $: reqUsed = $tokenUsage?.requestsUsed;
    $: reqLimit = $tokenUsage?.requestsLimit;
    $: reqRemaining = $tokenUsage?.requestsRemaining;
    $: sessionCalls = $tokenUsage?.apiCallCount || 0;
    $: todayCalls = $tokenUsage?.todayRequests || 0;
    $: cachedCount = $tokenUsage?.cachedTokens || 0;
    $: promptCount = $tokenUsage?.prompt || 0;
    $: cacheHitPct = (cachedCount + promptCount) > 0 ? Math.round((cachedCount / (cachedCount + promptCount)) * 100) : 0;
    $: quotaWindows = Array.isArray($tokenUsage?.quotaWindows) ? $tokenUsage.quotaWindows : [];

    $: displayCwd = $currentCwdStore
        ? ($currentCwdStore.replace(/\\/g, '/').split('/').filter(Boolean).pop() || 'root')
        : 'workspace';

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
            if (!e.target.closest('.capsule-dock-wrap')) {
                isActionDockOpen = false;
            }
        };
        window.addEventListener('click', closeMenus);
        return () => window.removeEventListener('click', closeMenus);
    });

    onDestroy(() => {
        if (streamingInterval) {
            clearInterval(streamingInterval);
        }
        if (recordingInterval) {
            clearInterval(recordingInterval);
        }
        if (dockCloseTimer) {
            clearTimeout(dockCloseTimer);
        }
    });

    function openActionDock() {
        if (dockCloseTimer) {
            clearTimeout(dockCloseTimer);
            dockCloseTimer = null;
        }
        isActionDockOpen = true;
    }

    function scheduleCloseActionDock() {
        if (dockCloseTimer) clearTimeout(dockCloseTimer);
        dockCloseTimer = setTimeout(() => {
            isActionDockOpen = false;
        }, 200);
    }

    function toggleActionDock() {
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
        } else {
            isPaletteOpen = false;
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
            isCwdDropdownOpen = false;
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
        inputText = '';
        if (textareaElement) {
            textareaElement.style.height = 'auto';
        }
        isPaletteOpen = false;
        sendUserPrompt(text, $attachmentsStore);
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

<div id="command-capsule-wrapper" class="command-capsule-wrapper">
    <CommandPalette isOpen={isPaletteOpen} on:close={() => isPaletteOpen = false} />

    {#if isTelemetryHudOpen}
        <div
            id="telemetry-hud-window"
            class="telemetry-hud-window"
            role="dialog"
            aria-label={$t('hud.title')}
        >
            <div class="telemetry-hud-header">
                <div class="telemetry-hud-title">
                    <span>{contextIcon}</span>
                    <span>{$t('hud.title')}</span>
                </div>
                <div class="telemetry-hud-actions">
                    <button type="button" class="telemetry-mini-btn" on:click={handleRefreshTelemetry}>
                        🔄 {$t('hud.refreshTelemetry')}
                    </button>
                    <button type="button" class="telemetry-mini-btn" on:click={() => isTelemetryHudOpen = false} aria-label={$t('modal.close')}>✕</button>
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
                        🗜️ {$t('banner.compressAction')}
                    </button>
                </div>
                <div class="telemetry-stats-grid">
                    <div class="telemetry-stat-box">
                        <span class="telemetry-stat-k">{$t('hud.prompt')}</span>
                        <span class="telemetry-stat-v" dir="ltr">{promptCount.toLocaleString()}</span>
                    </div>
                    <div class="telemetry-stat-box">
                        <span class="telemetry-stat-k">{$t('hud.output')}</span>
                        <span class="telemetry-stat-v" dir="ltr">{($tokenUsage?.completion || 0).toLocaleString()}</span>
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
                rows="1"
            ></textarea>

            <span class="capsule-hint" id="capsule-hint">{$t('composer.hint')}</span>
        </div>

        <!-- Controls Row -->
        <div class="capsule-controls-row">
            <div class="capsule-left-tools">
                <!-- Model Switcher Pill -->
                <button 
                    type="button" 
                    class="capsule-model-pill" 
                    id="capsule-model-pill" 
                    title={$t('composer.selectModel')}
                    on:click={openModelPicker}
                >
                    <span class="model-pill-icon">🤖</span>
                    <span class="model-pill-name" id="capsule-model-name"><bdi>{cleanModel}</bdi></span>
                    <span class="model-pill-arrow">▾</span>
                </button>

                <!-- Reasoning Effort Pill -->
                <button 
                    type="button" 
                    class="capsule-model-pill capsule-reasoning-pill" 
                    id="capsule-reasoning-pill" 
                    title={$t('composer.reasoningTitle', { effort: $selectedReasoningEffort || 'high' })}
                    on:click={openModelPicker}
                >
                    <span class="model-pill-icon">🧠</span>
                    <span class="model-pill-name" id="capsule-reasoning-name"><bdi>{$selectedReasoningEffort || 'high'}</bdi></span>
                </button>

                <!-- Always-Visible Context Window, Tokens & Requests HUD Pill -->
                <button 
                    type="button" 
                    class="capsule-model-pill capsule-context-pill {contextHealth}" 
                    id="capsule-context-pill" 
                    title={$t('composer.contextTitle', { used: formatTokens(contextTotal), remaining: formatTokens(contextRemaining), max: formatTokens(contextMax), pct: contextPercent })}
                    on:click|stopPropagation={toggleTelemetryHud}
                >
                    <span class="model-pill-icon">{contextIcon}</span>
                    <span class="model-pill-name" dir="ltr">
                        {formatTokens(contextTotal)} / {formatTokens(contextMax)} ({contextPercent}%)
                        {#if reqLimit !== null && reqLimit !== undefined}
                            · 📊 {reqUsed ?? 0}/{reqLimit}
                        {:else if sessionCalls > 0 || todayCalls > 0}
                            · 📊 {sessionCalls} {$t('hud.reqsShort')}
                        {/if}
                    </span>
                </button>
                {#if contextPercent >= 70}
                    <button
                        type="button"
                        class="capsule-model-pill capsule-context-pill {contextHealth} compress-action-tag"
                        title={$t('composer.compressTitle')}
                        on:click={handleQuickCompress}
                    >🗜️</button>
                {/if}

                <!-- Visual CWD Selector Chip -->
                <div style="position: relative; display: inline-flex; flex-shrink: 0;">
                    <button 
                        type="button" 
                        class="capsule-cwd-pill" 
                        id="capsule-cwd-pill" 
                        title={$t('composer.cwdTitle')}
                        on:click|stopPropagation={toggleCwdMenu}
                    >
                        <span>📁</span>
                        <span class="cwd-name"><bdi>{displayCwd}</bdi></span>
                        <span>▾</span>
                    </button>

                    {#if isCwdDropdownOpen}
                        <div class="cwd-dropdown-menu" role="menu" tabindex="-1" on:click|stopPropagation on:keydown|stopPropagation>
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

                <!-- Purple Neon Hover Action Dock (+) — declutters prompt bar -->
                <div
                    class="capsule-dock-wrap"
                    role="group"
                    aria-label={$t('dock.title')}
                    on:mouseenter={openActionDock}
                    on:mouseleave={scheduleCloseActionDock}
                >
                    <button
                        type="button"
                        class="capsule-tool-btn capsule-plus-neon {isActionDockOpen ? 'open' : ''}"
                        id="btn-capsule-attach"
                        aria-expanded={isActionDockOpen}
                        aria-controls="capsule-action-dock"
                        title={$t('dock.openMenu')}
                        on:click|stopPropagation={toggleActionDock}
                    >
                        <span class="plus-glyph">＋</span>
                    </button>

                    {#if isActionDockOpen}
                        <div
                            id="capsule-action-dock"
                            class="capsule-action-dock"
                            role="menu"
                            tabindex="-1"
                            aria-label={$t('dock.title')}
                            on:mouseenter={openActionDock}
                            on:mouseleave={scheduleCloseActionDock}
                        >
                            <div class="dock-header">{$t('dock.title')}</div>
                            <button type="button" role="menuitem" class="dock-item" style="--stagger: 0ms;" on:click={() => { isActionDockOpen = false; pickAttachment(); }}>
                                <span class="dock-icon">📎</span>
                                <span class="dock-label">{$t('dock.attach')}</span>
                            </button>
                            <button type="button" role="menuitem" class="dock-item" style="--stagger: 30ms;" on:click={() => { isActionDockOpen = false; toggleVoiceRecording(); }}>
                                <span class="dock-icon">🎙️</span>
                                <span class="dock-label">{$t('dock.voice')}</span>
                            </button>
                            <button type="button" role="menuitem" class="dock-item" style="--stagger: 60ms;" on:click={() => goTab('skills')}>
                                <span class="dock-icon">⚡</span>
                                <span class="dock-label">{$t('dock.skills')}</span>
                            </button>
                            <button type="button" role="menuitem" class="dock-item" style="--stagger: 90ms;" on:click={() => goTab('plugins')}>
                                <span class="dock-icon">🧩</span>
                                <span class="dock-label">{$t('dock.plugins')}</span>
                            </button>
                            <button type="button" role="menuitem" class="dock-item" style="--stagger: 120ms;" on:click={() => goTab('connectors')}>
                                <span class="dock-icon">🔌</span>
                                <span class="dock-label">{$t('dock.connectors')}</span>
                            </button>
                            <div class="dock-divider"></div>
                            <button type="button" role="menuitem" class="dock-item" style="--stagger: 150ms;" on:click={() => { isActionDockOpen = false; handleNewChat(); }}>
                                <span class="dock-icon">💬</span>
                                <span class="dock-label">{$t('dock.newChat')}</span>
                            </button>
                            <button type="button" role="menuitem" class="dock-item dock-item-danger" style="--stagger: 180ms;" on:click={() => { isActionDockOpen = false; handleClearChat(); }}>
                                <span class="dock-icon">🧹</span>
                                <span class="dock-label">{$t('dock.clearChat')}</span>
                            </button>
                        </div>
                    {/if}
                </div>
            </div>

            <div class="capsule-right-tools">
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
                <span class="capsule-enter-hint">{$t('composer.enterHint')}</span>
                <button
                    type="button"
                    class="capsule-action-btn {$isStreaming ? 'streaming' : ''}"
                    id="btn-capsule-action"
                    title={$isStreaming ? $t('composer.stop') : $t('composer.send')}
                    on:click={handleActionClick}
                >
                    <span class="action-icon" id="capsule-action-icon">
                        {$isStreaming ? '■' : '↑'}
                    </span>
                </button>
            </div>
        </div>
    </div>

    <!-- Global Bottom Status Bar -->
    <footer class="capsule-footer-bar">
        <span class="footer-left" id="footer-left-status" dir="ltr">
            {#if $isStreaming}
                {$t('status.thinking')} · {streamingSeconds}s
            {:else}
                HERMES / v{$appVersion}
            {/if}
        </span>
        <span class="footer-center">{$t('footer.tagline')}</span>
        <span class="footer-right" id="footer-right-status">
            <span class="footer-dot {$isConnected ? 'connected' : 'disconnected'}"></span>
            <span id="footer-right-text">{$isConnected ? $t('composer.connectedFooter') : $t('composer.disconnectedFooter')}</span>
        </span>
    </footer>
</div>
