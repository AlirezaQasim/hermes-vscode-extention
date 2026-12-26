<script>
    import { onMount, onDestroy } from 'svelte';
    import { isSketchOpenStore, showToast } from '../../state/uiStore';
    import { addAttachment } from '../../state/chatStore';
    import { modelConfigStore } from '../../state/modelStore';
    import { tStore as t } from '../../i18n';

    let canvasEl;
    let tool = 'pen'; // 'pen' | 'rect' | 'arrow'
    let shapes = [];
    let activeShape = null;
    let isDrawing = false;
    let themeObserver = null;

    $: activeModelId = ($modelConfigStore?.current?.model || '').toLowerCase();
    $: likelyVisionCapable = /(vl|vision|omni|gemini|gpt-4o|gpt-5|gpt-6|claude|gemma-4|pixtral|llava|sonnet|opus|fable)/i.test(activeModelId);

    function getThemeColors() {
        const isLight = typeof document !== 'undefined' && document.body.classList.contains('vscode-light');
        return {
            bg: isLight ? '#f8fafc' : '#141620',
            fg: isLight ? '#0f172a' : '#f1f5f9',
            grid: isLight ? 'rgba(15,23,42,0.06)' : 'rgba(255,255,255,0.05)'
        };
    }

    function drawArrow(ctx, x1, y1, x2, y2) {
        const headLen = 10;
        const angle = Math.atan2(y2 - y1, x2 - x1);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
        ctx.stroke();
    }

    function redraw() {
        if (!canvasEl) return;
        const ctx = canvasEl.getContext('2d');
        if (!ctx) return;
        const { bg, fg, grid } = getThemeColors();
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, canvasEl.width, canvasEl.height);

        // Subtle wireframe dot grid
        ctx.fillStyle = grid;
        for (let gx = 16; gx < canvasEl.width; gx += 20) {
            for (let gy = 16; gy < canvasEl.height; gy += 20) {
                ctx.fillRect(gx, gy, 1.5, 1.5);
            }
        }

        ctx.strokeStyle = fg;
        ctx.lineWidth = 2.2;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        const all = activeShape ? [...shapes, activeShape] : shapes;
        for (const s of all) {
            if (s.type === 'pen' && s.points.length >= 2) {
                ctx.beginPath();
                ctx.moveTo(s.points[0].x, s.points[0].y);
                for (let i = 1; i < s.points.length; i++) ctx.lineTo(s.points[i].x, s.points[i].y);
                ctx.stroke();
            } else if (s.type === 'rect') {
                ctx.strokeRect(s.x1, s.y1, s.x2 - s.x1, s.y2 - s.y1);
            } else if (s.type === 'arrow') {
                drawArrow(ctx, s.x1, s.y1, s.x2, s.y2);
            }
        }
    }

    function getPt(e) {
        const r = canvasEl.getBoundingClientRect();
        return {
            x: ((e.clientX - r.left) / r.width) * canvasEl.width,
            y: ((e.clientY - r.top) / r.height) * canvasEl.height
        };
    }

    function onPointerDown(e) {
        const p = getPt(e);
        isDrawing = true;
        if (tool === 'pen') activeShape = { type: 'pen', points: [p] };
        else activeShape = { type: tool, x1: p.x, y1: p.y, x2: p.x, y2: p.y };
        redraw();
    }

    function onPointerMove(e) {
        if (!isDrawing || !activeShape) return;
        const p = getPt(e);
        if (activeShape.type === 'pen') activeShape.points.push(p);
        else {
            activeShape.x2 = p.x;
            activeShape.y2 = p.y;
        }
        redraw();
    }

    function onPointerUp() {
        if (!isDrawing || !activeShape) return;
        isDrawing = false;
        shapes = [...shapes, activeShape];
        activeShape = null;
        redraw();
    }

    function undo() {
        shapes = shapes.slice(0, -1);
        redraw();
    }

    function clearCanvas() {
        shapes = [];
        activeShape = null;
        redraw();
    }

    function close() {
        isSketchOpenStore.set(false);
    }

    function attachPng() {
        if (!canvasEl) return;
        const dataUrl = canvasEl.toDataURL('image/png');
        const base64 = dataUrl.split(',')[1] || '';
        addAttachment({
            id: `sketch-${Date.now()}`,
            name: `sketch-${new Date().toLocaleTimeString().replace(/:/g, '-')}.png`,
            type: 'image',
            mimeType: 'image/png',
            size: Math.round((base64.length * 3) / 4),
            data: base64
        });
        showToast($t('sketch.attachedToast'));
        close();
    }

    function handleKeydown(e) {
        if (e.key === 'Escape' && $isSketchOpenStore) close();
    }

    $: if ($isSketchOpenStore && canvasEl) {
        requestAnimationFrame(redraw);
    }

    onMount(() => {
        window.addEventListener('pointerup', onPointerUp);
        window.addEventListener('keydown', handleKeydown);
        if (typeof MutationObserver !== 'undefined') {
            themeObserver = new MutationObserver(() => redraw());
            themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
        }
    });

    onDestroy(() => {
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('keydown', handleKeydown);
        if (themeObserver) themeObserver.disconnect();
    });
</script>

{#if $isSketchOpenStore}
    <div class="modal-overlay" on:click|self={close} role="presentation">
        <div class="modal-card sketch-modal-card" role="dialog" aria-modal="true" aria-label={$t('sketch.title')}>
            <div class="modal-header modal-header-split">
                <div class="modal-header-left">
                    <span class="modal-icon">🎨</span>
                    <h4 class="modal-title">{$t('sketch.title')}</h4>
                </div>
                <button type="button" class="modal-close-btn chrome-pill" on:click={close} aria-label={$t('modal.close')}>✕</button>
            </div>

            <div class="sketch-toolbar">
                <div class="sketch-tools-group">
                    <button type="button" class="sketch-tool-btn chrome-pill {tool === 'pen' ? 'active' : ''}" on:click={() => (tool = 'pen')}>{$t('sketch.pen')}</button>
                    <button type="button" class="sketch-tool-btn chrome-pill {tool === 'rect' ? 'active' : ''}" on:click={() => (tool = 'rect')}>{$t('sketch.rect')}</button>
                    <button type="button" class="sketch-tool-btn chrome-pill {tool === 'arrow' ? 'active' : ''}" on:click={() => (tool = 'arrow')}>{$t('sketch.arrow')}</button>
                </div>
                <div class="sketch-tools-group">
                    <button type="button" class="sketch-tool-btn chrome-pill" on:click={undo} disabled={shapes.length === 0}>{$t('sketch.undo')}</button>
                    <button type="button" class="sketch-tool-btn chrome-pill" on:click={clearCanvas}>{$t('sketch.clear')}</button>
                </div>
            </div>

            <div class="sketch-canvas-wrap">
                <canvas
                    bind:this={canvasEl}
                    width="420"
                    height="240"
                    class="sketch-canvas"
                    on:pointerdown={onPointerDown}
                    on:pointermove={onPointerMove}
                ></canvas>
                {#if !likelyVisionCapable}
                    <div class="sketch-vision-warn">⚠️ {$t('sketch.visionWarning')}</div>
                {/if}
            </div>

            <div class="modal-footer">
                <button type="button" class="btn-modal-cancel chrome-pill" on:click={close}>{$t('modal.cancel')}</button>
                <button type="button" class="btn-modal-confirm accent-gold-btn" on:click={attachPng}>{$t('sketch.attachBtn')}</button>
            </div>
        </div>
    </div>
{/if}
