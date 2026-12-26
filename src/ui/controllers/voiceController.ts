import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { spawn, type ChildProcess } from 'child_process';
import type { Logger } from '../../utils/logger';
import type { ConfigService } from '../../services';

/**
 * Manages Windows PowerShell voice capture lifecycle and multi-provider STT fallback.
 */
export class VoiceController {
    private logger: Logger;
    private configService: ConfigService;
    private extensionDir: string;
    private getCurrentModel: () => string;
    private post: (payload: Record<string, any>) => void;

    private activeRecorderProcess: ChildProcess | null = null;
    private activeRecordingOutputFile: string | null = null;
    private recordingTimer: NodeJS.Timeout | null = null;

    constructor(opts: {
        logger: Logger;
        configService: ConfigService;
        extensionDir: string;
        getCurrentModel: () => string;
        post: (payload: Record<string, any>) => void;
    }) {
        this.logger = opts.logger;
        this.configService = opts.configService;
        this.extensionDir = opts.extensionDir;
        this.getCurrentModel = opts.getCurrentModel;
        this.post = opts.post;
    }

    public async start(): Promise<void> {
        try {
            if (this.activeRecorderProcess) {
                this.logger.warn('Recording already in progress, stopping previous...');
                await this.stop();
            }

            const outputFile = path.join(os.tmpdir(), `hermes_voice_${Date.now()}.wav`);
            this.activeRecordingOutputFile = outputFile;

            const outScript = path.join(this.extensionDir, 'out', 'utils', 'recordAudio.ps1');
            const srcScript = path.join(this.extensionDir, 'src', 'utils', 'recordAudio.ps1');
            const finalScriptPath = fs.existsSync(outScript) ? outScript : srcScript;

            this.logger.info(`Starting voice recording: ${finalScriptPath} -> ${outputFile}`);

            const proc = spawn('powershell.exe', [
                '-NoProfile',
                '-ExecutionPolicy', 'Bypass',
                '-File', finalScriptPath,
                '-OutputFile', outputFile
            ], {
                stdio: ['pipe', 'pipe', 'pipe']
            });

            this.activeRecorderProcess = proc;

            proc.stdout.on('data', (data) => {
                const str = data.toString();
                if (str.includes('HERMES_RECORDING_STARTED')) {
                    this.post({ type: 'voiceRecordingState', state: 'recording' });
                }
            });

            proc.stderr.on('data', (data) => {
                this.logger.warn(`Voice recorder stderr: ${data.toString()}`);
            });

            proc.on('close', () => {
                this.activeRecorderProcess = null;
            });

            if (this.recordingTimer) clearTimeout(this.recordingTimer);
            this.recordingTimer = setTimeout(() => {
                if (this.activeRecorderProcess) {
                    this.stop();
                }
            }, 90000);
        } catch (error: any) {
            this.logger.error('Failed to start voice recording', error);
            this.post({
                type: 'voiceRecordingState',
                state: 'error',
                error: error?.message || 'Failed to start voice recording'
            });
        }
    }

    public async stop(): Promise<void> {
        if (this.recordingTimer) {
            clearTimeout(this.recordingTimer);
            this.recordingTimer = null;
        }

        const proc = this.activeRecorderProcess;
        const outputFile = this.activeRecordingOutputFile;
        this.activeRecorderProcess = null;

        if (!proc) {
            this.post({ type: 'voiceRecordingState', state: 'idle' });
            return;
        }

        try {
            this.post({ type: 'voiceRecordingState', state: 'processing' });
            try {
                if (proc.stdin) {
                    proc.stdin.write('STOP\n');
                    proc.stdin.end();
                }
            } catch (e) {
                this.logger.warn('Error writing STOP to recorder stdin', e);
            }

            await new Promise<void>((resolve) => {
                const timeout = setTimeout(() => {
                    try { proc.kill(); } catch {}
                    resolve();
                }, 3000);
                proc.on('close', () => {
                    clearTimeout(timeout);
                    resolve();
                });
            });

            await new Promise((r) => setTimeout(r, 200));
            if (!outputFile || !fs.existsSync(outputFile)) {
                throw new Error('Recorded audio file was not saved or is empty.');
            }
            const stats = fs.statSync(outputFile);
            if (stats.size <= 44) {
                throw new Error('No audio captured. Please check system microphone permissions.');
            }

            const base64Data = fs.readFileSync(outputFile).toString('base64');
            if (this.isVoiceCapableModel(this.getCurrentModel())) {
                this.post({
                    type: 'voiceAttachmentResult',
                    attachment: {
                        id: `voice-${Date.now()}`,
                        name: `voice-note-${new Date().toLocaleTimeString().replace(/:/g, '-')}.wav`,
                        path: outputFile,
                        type: 'file',
                        mimeType: 'audio/wav',
                        size: stats.size,
                        content: `[Voice Note: ${path.basename(outputFile)}]`
                    }
                });
                return;
            }

            let transcribedText = '';
            try {
                transcribedText = await this.performSpeechToText(base64Data, 'audio/wav');
            } catch (sttError: any) {
                this.logger.warn(`Speech-to-text failed: ${sttError?.message || sttError}`);
            }

            if (transcribedText) {
                this.post({ type: 'voiceTranscriptionResult', success: true, text: transcribedText });
            } else {
                this.post({
                    type: 'voiceAttachmentResult',
                    attachment: {
                        id: `voice-${Date.now()}`,
                        name: `voice-note-${new Date().toLocaleTimeString().replace(/:/g, '-')}.wav`,
                        path: outputFile,
                        type: 'file',
                        mimeType: 'audio/wav',
                        size: stats.size,
                        content: `[Voice Note (${(stats.size / 1024).toFixed(0)} KB)]`
                    },
                    warning: 'Auto transcription unavailable; attached recorded audio file to chat.'
                });
            }
        } catch (err: any) {
            this.logger.error('Error stopping voice recorder', err);
            this.post({
                type: 'voiceRecordingState',
                state: 'error',
                error: err?.message || 'Failed to process recorded audio'
            });
        } finally {
            this.post({ type: 'voiceRecordingState', state: 'idle' });
        }
    }

    public async handleTranscribe(audioData: string, mimeType: string): Promise<void> {
        try {
            const text = await this.performSpeechToText(audioData, mimeType);
            if (!text) throw new Error('No speech detected or no valid transcription API key configured.');
            this.post({ type: 'voiceTranscriptionResult', success: true, text });
        } catch (error: any) {
            this.post({
                type: 'voiceTranscriptionResult',
                success: false,
                error: error?.message || 'Voice transcription failed'
            });
        }
    }

    private isVoiceCapableModel(modelName: string): boolean {
        if (!modelName) return false;
        const m = modelName.toLowerCase();
        return m.includes('audio') || m.includes('realtime') || m.includes('voice') || m.includes('omni');
    }

    private async performSpeechToText(audioData: string, mimeType: string): Promise<string> {
        const env = await this.configService.readEnv();
        const googleKey = env['GOOGLE_API_KEY'] || env['GEMINI_API_KEY'] || process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY;
        const groqKey = env['GROQ_API_KEY'] || process.env.GROQ_API_KEY;
        const openaiKey = env['OPENAI_API_KEY'] || env['VOICE_TOOLS_OPENAI_KEY'] || process.env.OPENAI_API_KEY;
        const cleanMime = mimeType && mimeType.split(';')[0] ? mimeType.split(';')[0]!.trim() : 'audio/wav';

        if (googleKey) {
            try {
                const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${googleKey}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': googleKey },
                    body: JSON.stringify({
                        contents: [{
                            parts: [
                                { inline_data: { mime_type: cleanMime, data: audioData } },
                                { text: 'Transcribe the spoken audio verbatim in the original spoken language. Output ONLY the exact transcribed words.' }
                            ]
                        }],
                        generationConfig: { temperature: 0.1 }
                    })
                });
                if (res.ok) {
                    const data = (await res.json()) as any;
                    const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
                    if (text) return text;
                }
            } catch (e) {
                this.logger.warn('Google STT attempt error', e);
            }
        }

        if (groqKey) {
            try {
                const formData = new FormData();
                formData.append('file', new Blob([Buffer.from(audioData, 'base64')], { type: 'audio/wav' }), 'audio.wav');
                formData.append('model', 'whisper-large-v3-turbo');
                formData.append('response_format', 'text');
                const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${groqKey}` },
                    body: formData
                });
                if (res.ok) {
                    const text = (await res.text()).trim();
                    if (text) return text;
                }
            } catch (e) {
                this.logger.warn('Groq Whisper STT attempt error', e);
            }
        }

        if (openaiKey) {
            try {
                const formData = new FormData();
                formData.append('file', new Blob([Buffer.from(audioData, 'base64')], { type: 'audio/wav' }), 'audio.wav');
                formData.append('model', 'whisper-1');
                formData.append('response_format', 'text');
                const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${openaiKey}` },
                    body: formData
                });
                if (res.ok) {
                    const text = (await res.text()).trim();
                    if (text) return text;
                }
            } catch (e) {
                this.logger.warn('OpenAI Whisper STT attempt error', e);
            }
        }

        return '';
    }

    public dispose(): void {
        if (this.recordingTimer) {
            clearTimeout(this.recordingTimer);
            this.recordingTimer = null;
        }
        if (this.activeRecorderProcess) {
            try { this.activeRecorderProcess.kill(); } catch {}
            this.activeRecorderProcess = null;
        }
    }
}
