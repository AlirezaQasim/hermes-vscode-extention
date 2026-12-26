import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import type { Logger } from '../../utils/logger';

export function generateWebviewNonce(): string {
    return crypto.randomBytes(16).toString('hex');
}

/**
 * Builds the CSP-hardened HTML shell for the Hermes Webview panel.
 */
export function buildWebviewHtml(extensionPath: string, cspSource: string, logger: Logger): string {
    const nonce = generateWebviewNonce();
    const css = readAsset(extensionPath, ['out', 'ui', 'chatView.css'], ['src', 'ui', 'chatView.css'], logger);
    const js = readAsset(extensionPath, ['out', 'ui', 'chatView.js'], null, logger);

    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' https://cdn.jsdelivr.net; img-src ${cspSource} data: https:; font-src ${cspSource};">
    <style nonce="${nonce}">${css}</style>
    <script nonce="${nonce}" src="https://cdn.jsdelivr.net/npm/marked/marked.min.js"></script>
    <script nonce="${nonce}" src="https://cdn.jsdelivr.net/npm/highlight.js@11.9.0/lib/highlight.min.js"></script>
    <title>Hermes Agent Dashboard</title>
</head>
<body>
    <div id="app" style="height: 100%; width: 100%; display: flex; flex-direction: column; flex: 1 1 0%; min-height: 0; overflow: hidden;"></div>
    <script nonce="${nonce}">${js}</script>
</body>
</html>`;
}

function readAsset(
    extensionPath: string,
    primaryRel: string[],
    fallbackRel: string[] | null,
    logger: Logger
): string {
    try {
        const primary = path.join(extensionPath, ...primaryRel);
        if (fs.existsSync(primary)) {
            return fs.readFileSync(primary, 'utf8');
        }
        if (fallbackRel) {
            const fallback = path.join(extensionPath, ...fallbackRel);
            if (fs.existsSync(fallback)) {
                return fs.readFileSync(fallback, 'utf8');
            }
        }
    } catch (e) {
        logger.error(`Failed to read webview asset ${primaryRel.join('/')}`, e);
    }
    return '';
}
