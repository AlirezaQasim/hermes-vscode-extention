<script>
    import { onMount, afterUpdate } from 'svelte';
    import { messages, isStreaming } from '../../state/chatStore';
    import {
        activeTab,
        agentActivity,
        postToHost,
        showToast,
        tasksDrawerOpenStore,
        tasksPinnedStore
    } from '../../state/uiStore';
    import { modelConfigStore } from '../../state/modelStore';
    import { tStore as t } from '../../i18n';

    export let topPadding = 68;
    export let bottomPadding = 120;

    let timelineContainer;
    let prevMessageCount = 0;
    let prevLastMsgId = '';
    let shouldAutoScroll = true;
    let isProgrammaticScroll = false;
    let lastDrawerOpenScrollTop = 0;
    let wasDrawerOpen = false;
    let swapChoices = {};

    // Record scrollTop whenever unpinned drawer opens so deliberate scroll > 40px dismisses it
    $: if ($tasksDrawerOpenStore && !wasDrawerOpen) {
        wasDrawerOpen = true;
        lastDrawerOpenScrollTop = timelineContainer ? timelineContainer.scrollTop : 0;
    } else if (!$tasksDrawerOpenStore) {
        wasDrawerOpen = false;
    }

    // Build quick-swap candidate models for 404/401/429 recovery cards
    $: quickSwapCandidates = (() => {
        const curModel = $modelConfigStore?.current?.model || '';
        const list = [];
        for (const p of ($modelConfigStore?.providers || [])) {
            const hasAccess = p.keyStatus === 'valid' || p.keyStatus === 'oauth' || p.keyStatus === 'local' || p.hasKey;
            for (const m of (p.models || [])) {
                if (m.id === curModel) continue;
                const isFree = (m.tag || '').toLowerCase().includes('free') || m.id.includes(':free');
                if (hasAccess || isFree) {
                    list.push({ provider: p.id, model: m.id, label: `${m.name || m.id} (${p.id})` });
                }
                if (list.length >= 16) return list;
            }
        }
        return list;
    })();

    function handleQuickSwap(msgId) {
        const picked = swapChoices[msgId] || (quickSwapCandidates[0] ? `${quickSwapCandidates[0].provider}::${quickSwapCandidates[0].model}` : '');
        if (!picked) {
            $activeTab = 'models';
            return;
        }
        const [provider, ...rest] = picked.split('::');
        const model = rest.join('::');
        if (provider && model) {
            postToHost({ type: 'quickSwapModel', provider, model });
            showToast($t('chat.swappingModel', { model }));
        }
    }

    function sendPermissionDecision(requestId, decision) {
        postToHost({ type: 'permissionDecision', requestId, decision });
    }

    function formatTime(ts) {
        if (!ts) return '';
        try {
            const d = ts instanceof Date ? ts : new Date(ts);
            if (isNaN(d.getTime())) return '';
            return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        } catch {
            return '';
        }
    }

    function handleScroll() {
        if (!timelineContainer) return;
        const distFromBottom = timelineContainer.scrollHeight - timelineContainer.scrollTop - timelineContainer.clientHeight;
        shouldAutoScroll = distFromBottom < 100;

        if (!isProgrammaticScroll && $tasksDrawerOpenStore && !$tasksPinnedStore) {
            if (Math.abs(timelineContainer.scrollTop - lastDrawerOpenScrollTop) > 40) {
                tasksDrawerOpenStore.set(false);
            }
        }
    }

    function scrollToBottom(force = false) {
        if (timelineContainer && (force || shouldAutoScroll)) {
            requestAnimationFrame(() => {
                if (timelineContainer) {
                    isProgrammaticScroll = true;
                    timelineContainer.scrollTop = timelineContainer.scrollHeight;
                    requestAnimationFrame(() => {
                        isProgrammaticScroll = false;
                    });
                }
            });
        }
    }

    function isLastMsg(msg) {
        return $messages.length > 0 && $messages[$messages.length - 1]?.id === msg.id;
    }

    function escapeHtml(str) {
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function sanitizeHtml(html) {
        if (!html) return '';
        let out = String(html);
        // Strip active/dangerous elements and their contents
        out = out.replace(/<(script|style|iframe|object|embed|svg|math|form|input|button|textarea|select)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
        out = out.replace(/<(script|style|iframe|object|embed|meta|link|base)\b[^>]*\/?>/gi, '');
        // Strip inline event handlers (on*)
        out = out.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
        // Neutralize javascript:, vbscript:, and data:text/html URIs in href/src
        out = out.replace(/\s(href|src)\s*=\s*(["'])\s*(?:javascript:|vbscript:|data:text\/html)[^"']*\2/gi, ' $1="#"');
        // Add dir="auto" to block prose elements so mixed Persian/English sentences keep natural word order
        out = out.replace(/<(p|li|h[1-6]|blockquote)\b(?![^>]*\bdir=)/gi, '<$1 dir="auto"');
        // Isolate inline code spans inside prose
        out = out.replace(/<code\b(?![^>]*\bdir=)/gi, '<code dir="ltr"');
        return out;
    }

    function renderMarkdown(content) {
        if (!content) return '';
        try {
            if (typeof marked !== 'undefined' && marked.parse) {
                return sanitizeHtml(marked.parse(content));
            }
        } catch {
            // fallback to escaped text
        }
        return escapeHtml(content).replace(/\n/g, '<br>');
    }

    function isLastWithTools(msg, allMessages) {
        if (!msg.toolCalls || msg.toolCalls.length === 0) return false;
        for (let i = allMessages.length - 1; i >= 0; i--) {
            if (allMessages[i].toolCalls && allMessages[i].toolCalls.length > 0) {
                return allMessages[i].id === msg.id;
            }
        }
        return false;
    }

    function isToolMessage(msg) {
        if (msg.role === 'tool') return true;
        if (typeof msg.content === 'string') {
            const trimmed = msg.content.trim();
            if (trimmed.startsWith('{"') && trimmed.endsWith('}') && (trimmed.includes('"exit_code"') || trimmed.includes('"bytes_written"') || trimmed.includes('"root_path"'))) {
                return true;
            }
        }
        return false;
    }

    function hasLearnedSkill(msg) {
        if (!msg) return false;
        if (msg.learnedSkill || msg.isSkillLearning) return true;
        if (msg.toolCalls && Array.isArray(msg.toolCalls)) {
            return msg.toolCalls.some(tc => {
                if (tc.isSkill) return true;
                const name = (tc.name || tc.title || '').toLowerCase();
                return name.includes('skill') || name.includes('learn') || name.includes('teach') || name.includes('curator') || name.includes('memor');
            });
        }
        return false;
    }

    function isFailedTurn(msg) {
        if (msg.displayKind === 'failed_turn') return true;
        if (msg.errorMessage || msg.errorCode) return true;
        if (typeof msg.content === 'string') {
            const trimmed = msg.content.trim();
            if (trimmed.includes('Your request was not processed') || trimmed.includes('This turn did not complete')) {
                return true;
            }
        }
        return false;
    }

    function isDiffText(val) {
        if (typeof val !== 'string') return false;
        return /^(diff --git |@@ -\d+|--- .+\n\+\+\+ )/m.test(val);
    }

    function renderDiffLines(val) {
        return String(val)
            .split(/\r?\n/)
            .slice(0, 120)
            .map((line) => {
                const cls = line.startsWith('+') && !line.startsWith('+++')
                    ? 'diff-add'
                    : line.startsWith('-') && !line.startsWith('---')
                    ? 'diff-del'
                    : line.startsWith('@@')
                    ? 'diff-hunk'
                    : 'diff-ctx';
                return `<span class="${cls}">${escapeHtml(line)}</span>`;
            })
            .join('\n');
    }

    function setupCodeBlocks() {
        if (!timelineContainer) return;
        if (typeof hljs !== 'undefined') {
            timelineContainer.querySelectorAll('pre code').forEach(block => {
                if (!block.dataset.highlighted) {
                    try { hljs.highlightElement(block); } catch (e) {}
                }
            });
        }
        const copyLabel = $t('chat.copy');
        const copiedLabel = $t('chat.copied');
        const copyTitle = $t('chat.copyTitle');
        timelineContainer.querySelectorAll('pre').forEach(pre => {
            if (pre.closest('.code-block-wrapper') || pre.classList.contains('tool-result-pre')) return;
            const code = pre.querySelector('code');
            let lang = 'code';
            if (code) {
                const langClass = Array.from(code.classList).find(c => c.startsWith('language-'));
                if (langClass) lang = langClass.replace('language-', '');
            }

            const wrapper = document.createElement('div');
            wrapper.className = 'code-block-wrapper';
            wrapper.setAttribute('dir', 'ltr');
            const blockHeader = document.createElement('div');
            blockHeader.className = 'code-block-header';
            blockHeader.innerHTML = `<span>${escapeHtml(lang)}</span><button class="copy-button" type="button" title="${escapeHtml(copyTitle)}">📋 ${escapeHtml(copyLabel)}</button>`;

            const copyBtn = blockHeader.querySelector('.copy-button');
            if (copyBtn) {
                copyBtn.addEventListener('click', () => {
                    const text = code ? code.innerText : pre.innerText;
                    navigator.clipboard.writeText(text).then(() => {
                        copyBtn.textContent = `✓ ${copiedLabel}`;
                        setTimeout(() => { copyBtn.textContent = `📋 ${copyLabel}`; }, 2000);
                    });
                });
            }

            if (pre.parentNode) {
                pre.parentNode.insertBefore(wrapper, pre);
                wrapper.appendChild(blockHeader);
                wrapper.appendChild(pre);
            }
        });
    }

    // Incremental scroll stability: avoid jumping scroll position when unrelated messages don't change
    afterUpdate(() => {
        const count = $messages.length;
        const lastId = count > 0 ? ($messages[count - 1]?.id || '') : '';
        if (count !== prevMessageCount || lastId !== prevLastMsgId) {
            const isNewUserMsg = count > 0 && $messages[count - 1].role === 'user';
            prevMessageCount = count;
            prevLastMsgId = lastId;
            scrollToBottom(isNewUserMsg);
        }
        setupCodeBlocks();
    });

    onMount(() => {
        prevMessageCount = $messages.length;
        prevLastMsgId = $messages.length > 0 ? ($messages[$messages.length - 1]?.id || '') : '';
        scrollToBottom(true);
        setupCodeBlocks();
    });
</script>

<div
    id="messages-container"
    class="messages-container timeline-scroll-glass"
    style="padding-top: {topPadding}px; padding-bottom: {bottomPadding}px;"
    bind:this={timelineContainer}
    on:scroll={handleScroll}
>
    {#each $messages as msg (msg.id)}
        {#if msg.displayKind === 'edit_approval' && msg.permission}
            <div class="message role-edit-approval bubble-in" data-id={msg.id}>
                <div class="edit-approval-card">
                    <div class="edit-approval-header">
                        <span class="edit-approval-title">
                            <span class="edit-approval-glyph">⚚</span>
                            <bdi>{msg.permission.targetPath || msg.permission.title}</bdi>
                        </span>
                        <span class="status-badge badge-{msg.permission.decision === 'denied' ? 'error' : msg.permission.decision === 'approved' || msg.permission.decision === 'session' ? 'done' : 'warn'}">
                            {msg.permission.decision === 'denied'
                                ? $t('approval.denied')
                                : msg.permission.decision === 'session'
                                ? $t('approval.allowedSession')
                                : msg.permission.decision === 'approved'
                                ? $t('approval.approved')
                                : $t('approval.pending')}
                        </span>
                    </div>
                    {#if msg.permission.command}
                        <div class="edit-approval-cmd" dir="ltr"><code>{msg.permission.command}</code></div>
                    {/if}
                    {#if msg.permission.diffText}
                        <pre class="tool-result-pre diff-view edit-approval-diff" dir="ltr"><code>{@html renderDiffLines(msg.permission.diffText)}</code></pre>
                    {/if}
                    {#if !msg.permission.decision || msg.permission.decision === 'pending'}
                        <div class="edit-approval-actions">
                            <button type="button" class="approval-btn chrome-pill" on:click={() => sendPermissionDecision(msg.permission.requestId, 'deny')}>
                                {$t('approval.deny')}
                            </button>
                            <button type="button" class="approval-btn chrome-pill" on:click={() => sendPermissionDecision(msg.permission.requestId, 'allow_session')}>
                                {$t('approval.allowSession')}
                            </button>
                            <button type="button" class="approval-btn accent-gold-btn" on:click={() => sendPermissionDecision(msg.permission.requestId, 'allow_once')}>
                                {$t('approval.approve')}
                            </button>
                        </div>
                    {/if}
                </div>
            </div>
        {:else if msg.role === 'user'}
            <div class="message-row row-user bubble-in" data-id={msg.id}>
                <div class="message role-user user-bubble">
                    {#if msg.attachments && msg.attachments.length > 0}
                        <div class="message-attachments-row">
                            {#each msg.attachments as att}
                                <div class="message-attachment-pill">
                                    {#if att.type === 'image'}
                                        <span class="attachment-icon">🖼️</span>
                                        {#if att.data}
                                            <img src="data:{att.mimeType || 'image/png'};base64,{att.data}" alt={att.name} class="attachment-thumb" />
                                        {/if}
                                    {:else}
                                        <span class="attachment-icon">📄</span>
                                    {/if}
                                    <span class="attachment-name"><bdi>{att.name}</bdi></span>
                                </div>
                            {/each}
                        </div>
                    {/if}
                    <div class="user-bubble-content bidi-plaintext" dir="auto">
                        {@html renderMarkdown(msg.content)}
                    </div>
                    {#if msg.timestamp}
                        <div class="bubble-time" dir="ltr">{formatTime(msg.timestamp)}</div>
                    {/if}
                </div>
            </div>
        {:else if isToolMessage(msg)}
            <div class="message role-tool" data-id={msg.id}>
                <details class="tool-output-details">
                    <summary class="tool-output-summary">
                        <span class="tool-icon">⚙️</span>
                        <span class="tool-summary-title">{$t('chat.toolOutput')}</span>
                    </summary>
                    <div class="tool-output-content" dir="ltr">
                        <pre><code>{typeof msg.content === 'object' ? JSON.stringify(msg.content, null, 2) : msg.content}</code></pre>
                    </div>
                </details>
            </div>
        {:else if isFailedTurn(msg)}
            <div class="message role-failed-turn" data-id={msg.id}>
                <div class="failed-turn-banner">
                    <span class="failed-turn-icon">
                        {#if msg.errorCode === 'rate_limit' || (msg.errorMessage && msg.errorMessage.includes('429'))}
                            ⏳
                        {:else if msg.errorCode === 'auth_error' || (msg.errorMessage && (msg.errorMessage.includes('401') || msg.errorMessage.includes('auth')))}
                            🔑
                        {:else}
                            ⚠️
                        {/if}
                    </span>
                    <div class="failed-turn-body">
                        <div class="failed-turn-title">
                            {#if msg.errorCode === 'rate_limit' || (msg.errorMessage && msg.errorMessage.includes('429'))}
                                {$t('chat.error.rateLimitTitle')}
                            {:else if msg.errorCode === 'auth_error' || (msg.errorMessage && (msg.errorMessage.includes('401') || msg.errorMessage.includes('auth')))}
                                {$t('chat.error.authTitle')}
                            {:else if msg.errorCode === 'geo_restriction' || (msg.errorMessage && msg.errorMessage.includes('403'))}
                                {$t('chat.error.geoTitle')}
                            {:else if msg.errorMessage && msg.errorMessage.includes('404')}
                                {$t('chat.error.notFoundTitle')}
                            {:else}
                                {$t('chat.error.genericTitle')}
                            {/if}
                        </div>
                        <div class="failed-turn-desc">
                            {#if msg.errorCode === 'rate_limit' || (msg.errorMessage && msg.errorMessage.includes('429'))}
                                <div style="margin-bottom: 6px;">{$t('chat.error.rateLimitDesc')}</div>
                            {:else if msg.errorCode === 'auth_error' || (msg.errorMessage && (msg.errorMessage.includes('401') || msg.errorMessage.includes('auth')))}
                                <div style="margin-bottom: 6px;">{$t('chat.error.authDesc')}</div>
                            {:else}
                                <div style="margin-bottom: 6px;">{$t('chat.error.genericDesc')}</div>
                            {/if}

                            {#if msg.errorMessage}
                                <div class="failed-turn-raw-error" dir="ltr">
                                    <code>{msg.errorMessage}</code>
                                </div>
                            {:else if msg.content && msg.content !== 'Your request was not processed. Send it again if you still want me to carry it out.'}
                                <div class="failed-turn-raw-error" dir="ltr">
                                    <code>{msg.content}</code>
                                </div>
                            {/if}
                        </div>
                        <div class="failed-turn-actions">
                            {#if quickSwapCandidates.length > 0 && (msg.errorCode === 'not_found' || msg.errorCode === 'rate_limit' || msg.errorCode === 'auth_error' || (msg.errorMessage && /(404|401|429)/.test(msg.errorMessage)))}
                                <div class="quick-swap-row">
                                    <select
                                        class="quick-swap-select chrome-pill"
                                        value={swapChoices[msg.id] || `${quickSwapCandidates[0].provider}::${quickSwapCandidates[0].model}`}
                                        on:change={(e) => (swapChoices = { ...swapChoices, [msg.id]: e.currentTarget.value })}
                                    >
                                        {#each quickSwapCandidates as opt (`${opt.provider}::${opt.model}`)}
                                            <option value={`${opt.provider}::${opt.model}`}>{opt.label}</option>
                                        {/each}
                                    </select>
                                    <button type="button" class="btn-quick-swap accent-gold-btn" on:click={() => handleQuickSwap(msg.id)}>
                                        ↻ {$t('chat.quickSwapBtn')}
                                    </button>
                                </div>
                            {/if}
                            <button type="button" class="btn-change-model chrome-pill" on:click={() => ($activeTab = 'models')}>
                                ⚙️ {$t('chat.changeModelBtn')}
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        {:else}
            <div class="message role-assistant bubble-in" data-id={msg.id}>
                <div class="assistant-header-row">
                    <div class="assistant-avatar">⚚</div>
                    <span class="assistant-name">{$t('chat.hermes')}</span>
                    <span class="assistant-status-badge">
                        {#if isLastMsg(msg) && $isStreaming}
                            {#if $agentActivity.state === 'thinking'}
                                {$t('chat.status.thinking')}
                            {:else if $agentActivity.state === 'writing_skill'}
                                {$t('chat.status.writingSkill')}
                            {:else if $agentActivity.state === 'tool'}
                                {$t('chat.status.tool')}
                            {:else}
                                {$t('chat.status.responding')}
                            {/if}
                        {:else if msg.timestamp}
                            <span dir="ltr">{formatTime(msg.timestamp)}</span>
                        {:else}
                            {$t('chat.smartReply')}
                        {/if}
                    </span>
                </div>

                <!-- Live Thinking Block -->
                {#if msg.thinking || (isLastMsg(msg) && $isStreaming && ($agentActivity.state === 'thinking' || !msg.content))}
                    <div class="thinking {isLastMsg(msg) && $isStreaming && $agentActivity.state === 'thinking' ? 'thinking-streaming' : ''}">
                        <details open>
                            <summary>
                                <span class="thinking-summary-title">💭 {$t('chat.thinking')}</span>
                                {#if isLastMsg(msg) && $isStreaming && $agentActivity.state === 'thinking'}
                                    <span class="thinking-live-badge">
                                        <span class="live-dot"></span>
                                        <span>{$t('chat.thinkingLive')}</span>
                                    </span>
                                {/if}
                            </summary>
                            <div class="thinking-content bidi-plaintext" dir="auto">
                                {#if msg.thinking}
                                    {@html renderMarkdown(msg.thinking)}
                                    {#if isLastMsg(msg) && $isStreaming && $agentActivity.state === 'thinking'}
                                        <span class="cursor-typing">▌</span>
                                    {/if}
                                {:else}
                                    <div class="thinking-placeholder">
                                        <span class="spinning">↻</span>
                                        <span>{$t('chat.thinkingPlaceholder')}</span>
                                    </div>
                                {/if}
                            </div>
                        </details>
                    </div>
                {/if}

                <!-- Execution Timeline & Skill Creation Card -->
                {#if msg.toolCalls && msg.toolCalls.length > 0}
                    <div class="execution-timeline-container">
                        {#each msg.toolCalls as tc}
                            {#if tc.isSkill}
                                <div class="skill-creation-live-card {tc.status === 'done' ? 'card-done' : 'card-running'}">
                                    <div class="skill-creation-header">
                                        <span class="skill-icon">⚡</span>
                                        <div class="skill-info">
                                            <span class="skill-badge">{$t('chat.skillLearningBadge')}</span>
                                            <h4 class="skill-title"><bdi>{tc.skillName || tc.name}</bdi></h4>
                                        </div>
                                        <div class="skill-status-tag {tc.status === 'done' ? 'tag-done' : 'tag-running'}">
                                            {#if tc.status === 'done'}
                                                <span>✓ {$t('chat.skillSaved')}</span>
                                            {:else}
                                                <span class="spinning">↻</span>
                                                <span>{$t('chat.skillWriting')}</span>
                                            {/if}
                                        </div>
                                    </div>
                                    {#if tc.args}
                                        <div class="skill-body-details bidi-plaintext" dir="auto">
                                            {typeof tc.args === 'string' ? tc.args : (tc.args.description || tc.args.prompt || JSON.stringify(tc.args))}
                                        </div>
                                    {/if}
                                </div>
                            {:else}
                                <div class="timeline-step {tc.status === 'done' ? 'step-done' : tc.status === 'running' ? 'step-running' : 'step-error'}">
                                    <div class="timeline-node">
                                        {#if tc.status === 'done'}
                                            ✓
                                        {:else if tc.status === 'running'}
                                            <span class="spinning">↻</span>
                                        {:else}
                                            ✕
                                        {/if}
                                    </div>
                                    <div class="timeline-body">
                                        <div class="timeline-title-row">
                                            <span class="step-title"><bdi>{tc.title || tc.name || 'Tool Execution'}</bdi></span>
                                            <span class="step-status-badge {tc.status}">
                                                {tc.status === 'running' ? $t('tools.running') : tc.status === 'done' ? `✓ ${$t('tools.done')}` : `✕ ${$t('tools.error')}`}
                                            </span>
                                        </div>
                                        {#if tc.arguments || tc.args}
                                            <div class="step-meta" dir="ltr">
                                                {typeof (tc.arguments || tc.args) === 'string' ? (tc.arguments || tc.args) : JSON.stringify(tc.arguments || tc.args)}
                                            </div>
                                        {/if}
                                        {#if tc.result}
                                            <details class="tool-result-details">
                                                <summary class="tool-result-summary">{$t('chat.viewResult')}</summary>
                                                {#if typeof tc.result === 'string' && isDiffText(tc.result)}
                                                    <pre class="tool-result-pre diff-view" dir="ltr"><code>{@html renderDiffLines(tc.result)}</code></pre>
                                                {:else}
                                                    <pre class="tool-result-pre" dir="ltr"><code>{typeof tc.result === 'object' ? JSON.stringify(tc.result, null, 2) : tc.result}</code></pre>
                                                {/if}
                                            </details>
                                        {/if}
                                    </div>
                                </div>
                            {/if}
                        {/each}
                    </div>

                    {#if isLastWithTools(msg, $messages)}
                        {#if hasLearnedSkill(msg) || (isLastMsg(msg) && $agentActivity.state === 'writing_skill')}
                            <div class="learned-skill-card">
                                <span class="learned-skill-icon">⚡</span>
                                <div class="learned-skill-body">
                                    <h4 class="learned-skill-title">{$t('chat.learnedTitle')}</h4>
                                    <p class="learned-skill-desc">{$t('chat.learnedDesc')}</p>
                                </div>
                            </div>
                        {/if}

                        <div class="safety-guarantee-pill">
                            <span>🛡️ {$t('chat.safetyNote')}</span>
                        </div>
                    {/if}
                {/if}

                <!-- Assistant Output Content -->
                {#if msg.content}
                    <div class="assistant-content bidi-plaintext" dir="auto">
                        {@html renderMarkdown(msg.content)}
                        {#if isLastMsg(msg) && $isStreaming && $agentActivity.state === 'streaming'}
                            <span class="cursor-typing">▌</span>
                        {/if}
                    </div>
                {/if}
            </div>
        {/if}
    {/each}
</div>
