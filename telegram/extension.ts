// Pi Web — in-tree Telegram bridge extension.
// Ported 2026-12-12 from RobWasley/pi-telegram (fork of badlogic/pi-telegram, MIT).
// Changes vs the fork: config comes from a pi-web-owned sidecar (piweb-telegram.json,
// generated from ~/.pi/agent/piweb.yaml by server.mjs) instead of telegram.json;
// UI-only pairing commands removed (headless SDK session); sessions are named
// "telegram-…" on start; key events log to stdout (journald) since there is no
// TUI status bar. Loaded only into the bridge session via additionalExtensionPaths.
import { mkdir, readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { homedir } from "node:os";

import type { ImageContent, TextContent } from "@mariozechner/pi-ai";
import type { AgentMessage } from "@mariozechner/pi-agent-core";
import type { ExtensionAPI, ExtensionContext } from "@mariozechner/pi-coding-agent";
import { SessionManager } from "@mariozechner/pi-coding-agent";
import { Type } from "@sinclair/typebox";

interface TelegramConfig {
	botToken?: string;
	botUsername?: string;
	botId?: number;
	allowedUserId?: number;
	lastUpdateId?: number;
	/** In-tree: how many session files the sweep keeps (written by pi-web from piweb.yaml). */
	sessionRetentionCount?: number;
}

interface TelegramApiResponse<T> {
	ok: boolean;
	result?: T;
	description?: string;
	error_code?: number;
	parameters?: { retry_after?: number };
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

class TelegramApiError extends Error {
	readonly errorCode?: number;
	readonly httpStatus?: number;
	constructor(message: string, errorCode?: number, httpStatus?: number) {
		super(message);
		this.name = "TelegramApiError";
		this.errorCode = errorCode;
		this.httpStatus = httpStatus;
	}
}

function isTelegramBadRequest(error: unknown): boolean {
	return error instanceof TelegramApiError && (error.errorCode === 400 || error.httpStatus === 400);
}

function escapeTelegramHtml(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Convert common markdown to Telegram's HTML subset. Conservative by design:
// anything it doesn't recognise is left as escaped plain text.
function toTelegramHtml(markdown: string): string {
	const fenced: string[] = [];
	let text = markdown.replace(/```([^\n`]*)\n?([\s\S]*?)(?:```|$)/g, (_m, lang: string, code: string) => {
		const language = lang.trim().replace(/[^a-zA-Z0-9_-]/g, "");
		const cls = language ? ` class="language-${language}"` : "";
		fenced.push(`<pre><code${cls}>${escapeTelegramHtml(code.replace(/\n$/, ""))}</code></pre>`);
		return `\u0000${fenced.length - 1}\u0000`;
	});
	text = escapeTelegramHtml(text);
	// Inline code (contents already escaped above)
	text = text.replace(/`([^`\n]+)`/g, (_m, code: string) => `<code>${code}</code>`);
	// Links
	text = text.replace(/\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, label: string, url: string) => `<a href="${url}">${label}</a>`);
	// Headings → bold (Telegram HTML has no heading tags)
	text = text.replace(/^#{1,6}\s+(.+)$/gm, (_m, heading: string) => `<b>${heading}</b>`);
	// Bold
	text = text.replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>");
	text = text.replace(/__([^_\n]+)__/g, "<b>$1</b>");
	// Italic (word-boundary guards so snake_case isn't mangled)
	text = text.replace(/(?<![\w*])\*([^*\n]+)\*(?![\w*])/g, "<i>$1</i>");
	text = text.replace(/(?<![\w_])_([^_\n]+)_(?!\w)/g, "<i>$1</i>");
	// Strikethrough
	text = text.replace(/~~([^~\n]+)~~/g, "<s>$1</s>");
	// Blockquotes ("&gt;" because escaping already ran)
	text = text.replace(/^&gt;\s?(.*)$/gm, "<blockquote>$1</blockquote>");
	// Restore fenced code blocks
	text = text.replace(/\u0000(\d+)\u0000/g, (_m, index: string) => fenced[Number(index)]);
	return text;
}

interface TelegramUser {
	id: number;
	is_bot: boolean;
	first_name: string;
	username?: string;
}

interface TelegramChat {
	id: number;
	type: string;
}

interface TelegramPhotoSize {
	file_id: string;
	file_size?: number;
}

interface TelegramDocument {
	file_id: string;
	file_name?: string;
	mime_type?: string;
	file_size?: number;
}

interface TelegramVideo {
	file_id: string;
	file_name?: string;
	mime_type?: string;
	file_size?: number;
}

interface TelegramAudio {
	file_id: string;
	file_name?: string;
	mime_type?: string;
	file_size?: number;
}

interface TelegramVoice {
	file_id: string;
	mime_type?: string;
	file_size?: number;
}

interface TelegramAnimation {
	file_id: string;
	file_name?: string;
	mime_type?: string;
	file_size?: number;
}

interface TelegramSticker {
	file_id: string;
	emoji?: string;
}

interface TelegramFileInfo {
	file_id: string;
	fileName: string;
	mimeType?: string;
	isImage: boolean;
}

interface TelegramMessage {
	message_id: number;
	chat: TelegramChat;
	from?: TelegramUser;
	text?: string;
	caption?: string;
	media_group_id?: string;
	photo?: TelegramPhotoSize[];
	document?: TelegramDocument;
	video?: TelegramVideo;
	audio?: TelegramAudio;
	voice?: TelegramVoice;
	animation?: TelegramAnimation;
	sticker?: TelegramSticker;
	reply_to_message?: TelegramMessage;
}

interface TelegramUpdate {
	update_id: number;
	message?: TelegramMessage;
	edited_message?: TelegramMessage;
}

interface TelegramGetFileResult {
	file_path: string;
}

interface TelegramSentMessage {
	message_id: number;
}

interface DownloadedTelegramFile {
	path: string;
	fileName: string;
	isImage: boolean;
	mimeType?: string;
}

interface PendingTelegramTurn {
	chatId: number;
	replyToMessageId: number;
	queuedAttachments: QueuedAttachment[];
	content: Array<TextContent | ImageContent>;
	historyText: string;
}

type ActiveTelegramTurn = PendingTelegramTurn;

interface QueuedAttachment {
	path: string;
	fileName: string;
}

interface TelegramPreviewState {
	messageId?: number;
	replyToMessageId?: number;
	pendingText: string;
	lastSentText: string;
	flushTimer?: ReturnType<typeof setTimeout>;
}

interface TelegramMediaGroupState {
	messages: TelegramMessage[];
	flushTimer?: ReturnType<typeof setTimeout>;
}

// In-tree: pi-web generates this sidecar from piweb.yaml (settings page) and
// preserves the bridge-owned fields (lastUpdateId, pairing) across regenerations.
const CONFIG_PATH = join(homedir(), ".pi", "agent", "piweb-telegram.json");
// In-tree: pi-web writes this ledger of session files held by interactive web
// clients; /resume refuses to switch onto one (two-writers hazard, see pi-web.md).
const OPEN_LEDGER_PATH = join(homedir(), ".pi", "agent", "piweb-open.json");

function readOpenLedger(): Record<string, string> {
	try {
		return JSON.parse(readFileSync(OPEN_LEDGER_PATH, "utf8")) as Record<string, string>;
	} catch {
		return {};
	}
}
const TEMP_DIR = join(homedir(), ".pi", "agent", "tmp", "telegram");
const TELEGRAM_PREFIX = "[telegram]";
const MAX_MESSAGE_LENGTH = 4096;
const MAX_ATTACHMENTS_PER_TURN = 10;
const PREVIEW_THROTTLE_MS = 750;
const TELEGRAM_MEDIA_GROUP_DEBOUNCE_MS = 1200;
// Local patch: inbound attachments are kept for a week, then swept on session start.
const TEMP_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

// Local patch: every /new orphans the old session's .jsonl forever. Sweep on
// session_start, keeping the newest N files (filenames are timestamp-prefixed,
// so lexical order is chronological). Scoped to the bridge's own session dir
// via ctx.sessionManager.getSessionDir() — other projects' sessions are never
// touched. N comes from piweb.yaml (settings page), default 10.

// In-tree: how many recent sessions /sessions lists (the directory cap is 10 anyway)
const SESSION_LIST_LIMIT = 10;

async function sweepOldSessions(sessionDir: string, currentFile: string | undefined, keepCount: number): Promise<void> {
	try {
		const entries = await readdir(sessionDir, { withFileTypes: true });
		const files = entries
			.filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
			.map((entry) => entry.name)
			.sort();
		const keep = new Set(files.slice(-keepCount));
		if (currentFile) keep.add(basename(currentFile));
		for (const name of files) {
			if (keep.has(name)) continue;
			try {
				await unlink(join(sessionDir, name));
			} catch {
				// ignore per-file errors
			}
		}
	} catch {
		// session dir missing or unreadable; nothing to sweep
	}
}

async function sweepTempDirectory(): Promise<void> {
	try {
		const entries = await readdir(TEMP_DIR, { withFileTypes: true });
		const cutoff = Date.now() - TEMP_RETENTION_MS;
		for (const entry of entries) {
			if (!entry.isFile()) continue;
			try {
				const stats = await stat(join(TEMP_DIR, entry.name));
				if (stats.mtimeMs < cutoff) await unlink(join(TEMP_DIR, entry.name));
			} catch {
				// ignore per-file errors
			}
		}
	} catch {
		// directory missing or unreadable; nothing to sweep
	}
}
// Telegram keeps the "typing…" indicator up for ~5s after each sendChatAction.
const TYPING_ACTION_TTL_MS = 5000;
// Small buffer on top of the TTL, covering clients that render the indicator a
// touch longer than ~5s. Set to 0 if you'd rather have replies a hair faster.
const TYPING_INDICATOR_MARGIN_MS = 300;
// Local patch: reaction status on the received message — 👀 while pi works on
// it, 👍 once the reply has been delivered.
const REACTION_EYES = "👀";
const REACTION_THUMBS_UP = "👍";

const SYSTEM_PROMPT_SUFFIX = `

Telegram bridge extension is active.
- Messages forwarded from Telegram are prefixed with "[telegram]".
- [telegram] messages may include local temp file paths for Telegram attachments. Read those files as needed.
- If a [telegram] user asked for a file or generated artifact, use the telegram_attach tool with the local file path so the extension can send it with your next final reply.
- Do not assume mentioning a local file path in plain text will send it to Telegram. Use telegram_attach.`;

function isTelegramPrompt(prompt: string): boolean {
	return prompt.trimStart().startsWith(TELEGRAM_PREFIX);
}

function sanitizeFileName(name: string): string {
	return name.replace(/[^a-zA-Z0-9._-]+/g, "_");
}

function guessExtensionFromMime(mimeType: string | undefined, fallback: string): string {
	if (!mimeType) return fallback;
	const normalized = mimeType.toLowerCase();
	if (normalized === "image/jpeg") return ".jpg";
	if (normalized === "image/png") return ".png";
	if (normalized === "image/webp") return ".webp";
	if (normalized === "image/gif") return ".gif";
	if (normalized === "audio/ogg") return ".ogg";
	if (normalized === "audio/mpeg") return ".mp3";
	if (normalized === "audio/wav") return ".wav";
	if (normalized === "video/mp4") return ".mp4";
	if (normalized === "application/pdf") return ".pdf";
	return fallback;
}

function guessMediaType(path: string): string | undefined {
	const ext = extname(path).toLowerCase();
	if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
	if (ext === ".png") return "image/png";
	if (ext === ".webp") return "image/webp";
	if (ext === ".gif") return "image/gif";
	return undefined;
}

function isImageMimeType(mimeType: string | undefined): boolean {
	return mimeType?.toLowerCase().startsWith("image/") ?? false;
}

function formatTokens(count: number): string {
	if (count < 1000) return count.toString();
	if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1000000) return `${Math.round(count / 1000)}k`;
	if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
	return `${Math.round(count / 1000000)}M`;
}

const FENCE_LINE = /^\s*```/;

// Split long text into Telegram-sized chunks at paragraph boundaries, never
// inside a fenced code block, and never mid-line unless a single line exceeds
// the limit.
function chunkTelegramText(text: string): string[] {
	const normalized = text.replace(/\r\n/g, "\n");
	if (normalized.length <= MAX_MESSAGE_LENGTH) return [normalized];

	const lines = normalized.split("\n");
	const blocks: string[] = [];
	let current = "";
	let inFence = false;
	for (const line of lines) {
		const isFence = FENCE_LINE.test(line);
		if (!inFence && line.trim().length === 0) {
			if (current.length > 0) {
				blocks.push(current);
				current = "";
			}
			continue;
		}
		current = current.length > 0 ? `${current}\n${line}` : line;
		if (isFence) inFence = !inFence;
	}
	if (current.length > 0) blocks.push(current);

	const splitOversizedBlock = (block: string): string[] => {
		if (block.length <= MAX_MESSAGE_LENGTH) return [block];
		const parts: string[] = [];
		let lineCurrent = "";
		for (const line of block.split("\n")) {
			const candidate = lineCurrent.length === 0 ? line : `${lineCurrent}\n${line}`;
			if (candidate.length <= MAX_MESSAGE_LENGTH) {
				lineCurrent = candidate;
				continue;
			}
			if (lineCurrent.length > 0) {
				parts.push(lineCurrent);
				lineCurrent = "";
			}
			if (line.length <= MAX_MESSAGE_LENGTH) {
				lineCurrent = line;
				continue;
			}
			for (let i = 0; i < line.length; i += MAX_MESSAGE_LENGTH) {
				parts.push(line.slice(i, i + MAX_MESSAGE_LENGTH));
			}
		}
		if (lineCurrent.length > 0) parts.push(lineCurrent);
		return parts;
	};

	const chunks: string[] = [];
	let chunk = "";
	const flushChunk = (): void => {
		if (chunk.trim().length > 0) chunks.push(chunk);
		chunk = "";
	};
	for (const block of blocks) {
		for (const part of splitOversizedBlock(block)) {
			const candidate = chunk.length === 0 ? part : `${chunk}\n\n${part}`;
			if (candidate.length <= MAX_MESSAGE_LENGTH) {
				chunk = candidate;
			} else {
				flushChunk();
				chunk = part;
			}
		}
	}
	flushChunk();
	return chunks;
}

async function readConfig(): Promise<TelegramConfig> {
	try {
		const content = await readFile(CONFIG_PATH, "utf8");
		const parsed = JSON.parse(content) as TelegramConfig;
		return parsed;
	} catch {
		return {};
	}
}

async function writeConfig(config: TelegramConfig): Promise<void> {
	await mkdir(join(homedir(), ".pi", "agent"), { recursive: true });
	await writeFile(CONFIG_PATH, JSON.stringify(config, null, "\t") + "\n", "utf8");
}

export default function (pi: ExtensionAPI) {
	let config: TelegramConfig = {};
	let pollingController: AbortController | undefined;
	let pollingPromise: Promise<void> | undefined;
	let queuedTelegramTurns: PendingTelegramTurn[] = [];
	let activeTelegramTurn: ActiveTelegramTurn | undefined;
	let typingInterval: ReturnType<typeof setInterval> | undefined;
	let lastTypingPingAt = 0;
	// The most recent in-flight sendChatAction, so the end-of-turn wait can await
	// it and measure the indicator from when Telegram actually received it.
	let typingPingInFlight: Promise<void> | undefined;
	let currentAbort: (() => void) | undefined;
	let preserveQueuedTurnsAsHistory = false;
	// /thinking and /tools relay toggles — in-memory per bridge session instance
	// (reset on /new, /resume, or restart). When on, extras are sent after each
	// successful reply: thinking in a code block, each tool output in its own.
	let relayThinking = false;
	let relayToolOutput = false;
	let previewState: TelegramPreviewState | undefined;
	// In-tree: the chat target for the /resume wrapper's replies (command ctxs
	// don't carry one; the event handler captures it before dispatching)
	let lastResumeTarget: { chatId: number; messageId: number } | undefined;
	// Local patch: render markdown as Telegram HTML; set false permanently after
	// the API rejects our HTML once (400) and fall back to plain text.
	let htmlParsing = true;
	const mediaGroups = new Map<string, TelegramMediaGroupState>();

	function updateStatus(ctx: ExtensionContext, error?: string): void {
		// In-tree: headless SDK sessions have no UI — and accessing ctx.ui.theme
		// there throws ("Theme not initialized", interactive-only). The status bar
		// is cosmetic and setStatus is a no-op headless, so skip it entirely.
		if (!ctx.hasUI) return;
		const theme = ctx.ui.theme;
		const label = theme.fg("accent", "telegram");
		if (error) {
			ctx.ui.setStatus("telegram", `${label} ${theme.fg("error", "error")} ${theme.fg("muted", error)}`);
			return;
		}
		if (!config.botToken) {
			ctx.ui.setStatus("telegram", `${label} ${theme.fg("muted", "not configured")}`);
			return;
		}
		if (!pollingPromise) {
			ctx.ui.setStatus("telegram", `${label} ${theme.fg("muted", "disconnected")}`);
			return;
		}
		if (!config.allowedUserId) {
			ctx.ui.setStatus("telegram", `${label} ${theme.fg("warning", "awaiting pairing")}`);
			return;
		}
		if (activeTelegramTurn || queuedTelegramTurns.length > 0) {
			const queued = queuedTelegramTurns.length > 0 ? theme.fg("muted", ` +${queuedTelegramTurns.length} queued`) : "";
			ctx.ui.setStatus("telegram", `${label} ${theme.fg("accent", "processing")}${queued}`);
			return;
		}
		ctx.ui.setStatus("telegram", `${label} ${theme.fg("success", "connected")}`);
	}

	// Local patch (2026-12-07): retry transient Telegram API failures. Without
	// this, a single 429 or network blip on the FINAL sendMessage silently loses
	// the whole reply (pi swallows event-handler errors): the user just sees the
	// typing indicator stop and no message ever arrives.
	async function callTelegram<TResponse>(
		method: string,
		body: Record<string, unknown>,
		options?: { signal?: AbortSignal },
	): Promise<TResponse> {
		if (!config.botToken) throw new Error("Telegram bot token is not configured");
		const maxAttempts = 4;
		let lastError: unknown;
		for (let attempt = 1; attempt <= maxAttempts; attempt++) {
			try {
				const response = await fetch(`https://api.telegram.org/bot${config.botToken}/${method}`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
					signal: options?.signal,
				});
				const data = (await response.json()) as TelegramApiResponse<TResponse>;
				if (data.ok && data.result !== undefined) {
					return data.result;
				}
				const retryAfterMs =
					data.error_code === 429 && typeof data.parameters?.retry_after === "number"
						? data.parameters.retry_after * 1000
						: undefined;
				const retryable = data.error_code === 429 || data.error_code === undefined || response.status >= 500;
				if (retryable && attempt < maxAttempts) {
					lastError = new TelegramApiError(data.description || `Telegram API ${method} failed`, data.error_code, response.status);
					await sleep(retryAfterMs ?? 500 * attempt);
					continue;
				}
				throw new TelegramApiError(data.description || `Telegram API ${method} failed`, data.error_code, response.status);
			} catch (error) {
				if (options?.signal?.aborted) throw error;
				lastError = error;
				if (attempt < maxAttempts) {
					await sleep(500 * attempt);
					continue;
				}
			}
		}
		throw lastError instanceof Error ? lastError : new Error(String(lastError));
	}

	async function callTelegramMultipart<TResponse>(
		method: string,
		fields: Record<string, string>,
		fileField: string,
		filePath: string,
		fileName: string,
		options?: { signal?: AbortSignal },
	): Promise<TResponse> {
		if (!config.botToken) throw new Error("Telegram bot token is not configured");
		const form = new FormData();
		for (const [key, value] of Object.entries(fields)) {
			form.set(key, value);
		}
		const buffer = await readFile(filePath);
		form.set(fileField, new Blob([buffer]), fileName);
		// Local patch: same retry policy as callTelegram. Previously attachment
		// uploads were single-shot, so one 429/network blip lost the attachment.
		const maxAttempts = 4;
		let lastError: unknown;
		for (let attempt = 1; attempt <= maxAttempts; attempt++) {
			try {
				const response = await fetch(`https://api.telegram.org/bot${config.botToken}/${method}`, {
					method: "POST",
					body: form,
					signal: options?.signal,
				});
				const data = (await response.json()) as TelegramApiResponse<TResponse>;
				if (data.ok && data.result !== undefined) {
					return data.result;
				}
				const retryAfterMs =
					data.error_code === 429 && typeof data.parameters?.retry_after === "number"
						? data.parameters.retry_after * 1000
						: undefined;
				const retryable = data.error_code === 429 || data.error_code === undefined || response.status >= 500;
				if (retryable && attempt < maxAttempts) {
					lastError = new TelegramApiError(data.description || `Telegram API ${method} failed`, data.error_code, response.status);
					await sleep(retryAfterMs ?? 500 * attempt);
					continue;
				}
				throw new TelegramApiError(data.description || `Telegram API ${method} failed`, data.error_code, response.status);
			} catch (error) {
				if (options?.signal?.aborted) throw error;
				lastError = error;
				if (attempt < maxAttempts) {
					await sleep(500 * attempt);
					continue;
				}
			}
		}
		throw lastError instanceof Error ? lastError : new Error(String(lastError));
	}

	// Send via Telegram with markdown→HTML rendering, falling back to plain text
	// if the API rejects the generated HTML (or it would exceed the limit).
	async function callWithHtmlFallback<TResponse>(
		method: string,
		plainBody: Record<string, unknown>,
		rawText: string,
	): Promise<TResponse> {
		if (htmlParsing) {
			const html = toTelegramHtml(rawText);
			if (html.length <= MAX_MESSAGE_LENGTH) {
				try {
					return await callTelegram<TResponse>(method, { ...plainBody, text: html, parse_mode: "HTML" });
				} catch (error) {
					if (!isTelegramBadRequest(error)) throw error;
					// A 400 about the reply target (deleted message) is not a
					// rendering problem — don't disable HTML for it.
					if (!/repl|message_id/i.test(error instanceof Error ? error.message : "")) {
						htmlParsing = false;
					}
				}
			}
		}
		return await callTelegram<TResponse>(method, plainBody);
	}

	async function downloadTelegramFile(fileId: string, suggestedName: string): Promise<string> {
		if (!config.botToken) throw new Error("Telegram bot token is not configured");
		const file = await callTelegram<TelegramGetFileResult>("getFile", { file_id: fileId });
		await mkdir(TEMP_DIR, { recursive: true });
		const targetPath = join(TEMP_DIR, `${Date.now()}-${sanitizeFileName(suggestedName)}`);
		const response = await fetch(`https://api.telegram.org/file/bot${config.botToken}/${file.file_path}`);
		if (!response.ok) throw new Error(`Failed to download Telegram file: ${response.status}`);
		const arrayBuffer = await response.arrayBuffer();
		await writeFile(targetPath, Buffer.from(arrayBuffer));
		return targetPath;
	}

	function startTypingLoop(ctx: ExtensionContext, chatId?: number): void {
		const targetChatId = chatId ?? activeTelegramTurn?.chatId;
		if (typingInterval || targetChatId === undefined) return;

		const sendTyping = async (): Promise<void> => {
			try {
				await callTelegram("sendChatAction", { chat_id: targetChatId, action: "typing" });
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				updateStatus(ctx, `typing failed: ${message}`);
			}
			// Timestamp only once the ping is confirmed delivered — that's when
			// Telegram starts showing the indicator. Timestamping at send time let
			// network latency (e.g. over the VPN) make "…" linger after the reply.
			lastTypingPingAt = Date.now();
		};

		const ping = (): void => {
			typingPingInFlight = sendTyping();
		};
		ping();
		typingInterval = setInterval(ping, 4000);
	}

	function stopTypingLoop(): void {
		if (!typingInterval) return;
		clearInterval(typingInterval);
		typingInterval = undefined;
	}

	// Local patch (2026-12-08): Telegram shows "typing…" for ~5s after the last
	// sendChatAction ping. Stopping the loop alone leaves the three dots lingering
	// over the just-delivered final reply, so wait out the indicator's TTL first.
	async function waitForTypingIndicatorToExpire(): Promise<void> {
		// Await any in-flight ping first so we measure the indicator's remaining
		// lifetime from when Telegram received it, not when we sent it.
		await typingPingInFlight;
		typingPingInFlight = undefined;
		const remaining = TYPING_ACTION_TTL_MS + TYPING_INDICATOR_MARGIN_MS - (Date.now() - lastTypingPingAt);
		if (remaining > 0) {
			await new Promise((resolve) => setTimeout(resolve, remaining));
		}
	}

	// Local patch: start the next queued turn, announcing dispatch failures in
	// chat rather than letting pi swallow them (which previously stranded queued
	// messages with only the "Queued (position N)" ack shown).
	function dispatchNextQueuedTurn(ctx: ExtensionContext): void {
		const nextTurn = queuedTelegramTurns[0];
		if (!nextTurn) return;
		startTypingLoop(ctx, nextTurn.chatId);
		updateStatus(ctx);
		try {
			pi.sendUserMessage(nextTurn.content);
		} catch (error) {
			stopTypingLoop();
			updateStatus(ctx);
			const message = error instanceof Error ? error.message : String(error);
			void sendTextReply(nextTurn.chatId, nextTurn.replyToMessageId, `Failed to forward queued message to pi: ${message}`);
		}
	}

	function isAssistantMessage(message: AgentMessage): boolean {
		return (message as unknown as { role?: string }).role === "assistant";
	}

	// Local patch: /new and /compact used to refuse while busy ("send stop
	// first"). Now they abort the active turn and wait for it to finish.
	async function abortAndAwaitIdle(ctx: ExtensionContext, chatId: number, replyToMessageId: number, busyMessage: string): Promise<boolean> {
		if (ctx.isIdle()) return true;
		if (!currentAbort) {
			await sendTextReply(chatId, replyToMessageId, "pi is busy but there is no active turn to abort; try again shortly.");
			return false;
		}
		await sendTextReply(chatId, replyToMessageId, busyMessage);
		currentAbort();
		const deadline = Date.now() + 20000;
		while (!ctx.isIdle() && Date.now() < deadline) {
			await sleep(250);
		}
		if (!ctx.isIdle()) {
			await sendTextReply(chatId, replyToMessageId, "Turn didn't finish after abort; try again.");
			return false;
		}
		return true;
	}

	// Local patch: reaction status on the received message (setMessageReaction).
	// Best effort only — a failed reaction must never affect message flow. An
	// empty emoji list clears the bot's reaction.
	async function setReaction(chatId: number, messageId: number, emoji?: string): Promise<void> {
		try {
			await callTelegram("setMessageReaction", {
				chat_id: chatId,
				message_id: messageId,
				reaction: emoji ? [{ type: "emoji", emoji }] : [],
				is_big: false,
			});
		} catch {
			// ignore
		}
	}

	function getMessageText(message: AgentMessage): string {
		const value = message as unknown as Record<string, unknown>;
		const content = Array.isArray(value.content) ? value.content : [];
		return content
			.filter((block): block is { type: string; text?: string } => typeof block === "object" && block !== null && "type" in block)
			.filter((block) => block.type === "text" && typeof block.text === "string")
			.map((block) => block.text as string)
			.join("")
			.trim();
	}

	async function clearPreview(chatId: number): Promise<void> {
		const state = previewState;
		if (!state) return;
		if (state.flushTimer) {
			clearTimeout(state.flushTimer);
			state.flushTimer = undefined;
		}
		previewState = undefined;
		// Local patch: the streaming preview is a real message now (editMessageText
		// transport), so dropping it means deleting it — otherwise an aborted or
		// errored turn would leave a truncated fragment sitting in the chat.
		if (state.messageId !== undefined) {
			try {
				await callTelegram("deleteMessage", { chat_id: chatId, message_id: state.messageId });
			} catch {
				// ignore
			}
		}
	}

	async function flushPreview(chatId: number): Promise<void> {
		const state = previewState;
		if (!state) return;
		state.flushTimer = undefined;
		const text = state.pendingText.trim();
		if (!text || text === state.lastSentText) return;
		const truncated = text.length > MAX_MESSAGE_LENGTH ? text.slice(0, MAX_MESSAGE_LENGTH) : text;

		if (state.messageId === undefined) {
			// First flush: send the preview message, quote-replying the user's
			// message so the streamed reply (which becomes the final one) is
			// threaded under what it answers.
			const reply = state.replyToMessageId;
			const body: Record<string, unknown> = { chat_id: chatId, text: truncated };
			if (reply && reply > 0) body.reply_to_message_id = reply;
			try {
				const sent = await callWithHtmlFallback<TelegramSentMessage>("sendMessage", body, truncated);
				state.messageId = sent.message_id;
			} catch (error) {
				// The quoted message may have been deleted; retry unquoted.
				if (reply && reply > 0 && isTelegramBadRequest(error)) {
					const sent = await callWithHtmlFallback<TelegramSentMessage>("sendMessage", { chat_id: chatId, text: truncated }, truncated);
					state.messageId = sent.message_id;
				} else {
					throw error;
				}
			}
		} else {
			await callWithHtmlFallback("editMessageText", { chat_id: chatId, message_id: state.messageId, text: truncated }, truncated);
		}
		state.lastSentText = truncated;
	}

	function schedulePreviewFlush(chatId: number): void {
		if (!previewState || previewState.flushTimer) return;
		previewState.flushTimer = setTimeout(() => {
			void flushPreview(chatId);
		}, PREVIEW_THROTTLE_MS);
	}

	async function finalizePreview(chatId: number): Promise<boolean> {
		const state = previewState;
		if (!state) return false;
		await flushPreview(chatId);
		const finalText = (state.pendingText.trim() || state.lastSentText).trim();
		if (!finalText) {
			await clearPreview(chatId);
			return false;
		}
		// Message transport: flushPreview already sent/edited the preview message to
		// the final text, so that message IS the reply. Just stop tracking it.
		previewState = undefined;
		return state.messageId !== undefined;
	}

	async function sendTextReply(chatId: number, replyToMessageId: number, text: string): Promise<number | undefined> {
		const chunks = chunkTelegramText(text);
		let lastMessageId: number | undefined;
		for (const [index, chunk] of chunks.entries()) {
			// Quote only the first chunk so multi-part replies don't repeat it.
			const withReply = index === 0 && replyToMessageId > 0;
			const body: Record<string, unknown> = { chat_id: chatId, text: chunk };
			if (withReply) body.reply_to_message_id = replyToMessageId;
			try {
				const sent = await callWithHtmlFallback<TelegramSentMessage>("sendMessage", body, chunk);
				lastMessageId = sent.message_id;
			} catch (error) {
				// The quoted message may have been deleted; retry unquoted.
				if (withReply && isTelegramBadRequest(error)) {
					const sent = await callWithHtmlFallback<TelegramSentMessage>("sendMessage", { chat_id: chatId, text: chunk }, chunk);
					lastMessageId = sent.message_id;
				} else {
					throw error;
				}
			}
		}
		return lastMessageId;
	}

	async function sendQueuedAttachments(turn: ActiveTelegramTurn): Promise<void> {
		for (const attachment of turn.queuedAttachments) {
			try {
				const mediaType = guessMediaType(attachment.path);
				const method = mediaType ? "sendPhoto" : "sendDocument";
				const fieldName = mediaType ? "photo" : "document";
				await callTelegramMultipart<TelegramSentMessage>(
					method,
					{
						chat_id: String(turn.chatId),
					},
					fieldName,
					attachment.path,
					attachment.fileName,
				);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				await sendTextReply(turn.chatId, turn.replyToMessageId, `Failed to send attachment ${attachment.fileName}: ${message}`);
			}
		}
	}

	function extractAssistantText(messages: AgentMessage[]): { text?: string; stopReason?: string; errorMessage?: string } {
		for (let i = messages.length - 1; i >= 0; i--) {
			const message = messages[i] as unknown as Record<string, unknown>;
			if (message.role !== "assistant") continue;
			const stopReason = typeof message.stopReason === "string" ? message.stopReason : undefined;
			const errorMessage = typeof message.errorMessage === "string" ? message.errorMessage : undefined;
			const content = Array.isArray(message.content) ? message.content : [];
			const text = content
				.filter((block): block is { type: string; text?: string } => typeof block === "object" && block !== null && "type" in block)
				.filter((block) => block.type === "text" && typeof block.text === "string")
				.map((block) => block.text as string)
				.join("")
				.trim();
			return { text: text || undefined, stopReason, errorMessage };
		}
		return {};
	}

	// --- /thinking and /tools relay ------------------------------------------
	// Extras built from the turn's messages after the main reply landed. Caps
	// keep each message under Telegram's 4096 limit so the code fences never
	// get split across chunks.
	const RELAY_THINKING_CAP = 3500;
	const RELAY_TOOL_CAP = 1500;
	const RELAY_TOOL_MAX = 8;

	function truncateRelay(text: string, cap: number): string {
		if (text.length <= cap) return text;
		return `${text.slice(0, cap)}\n… [truncated ${text.length - cap} chars]`;
	}

	function buildRelayMessages(messages: AgentMessage[]): string[] {
		const out: string[] = [];
		const thinking: string[] = [];
		const tools: string[] = [];
		for (const message of messages) {
			const m = message as unknown as Record<string, unknown>;
			const content = Array.isArray(m.content) ? m.content : [];
			if (m.role === "assistant") {
				for (const block of content) {
					if (block && typeof block === "object") {
						const b = block as Record<string, unknown>;
						if (b.type === "thinking" && typeof b.thinking === "string" && b.thinking.trim()) {
							thinking.push(b.thinking.trim());
						}
					}
				}
			} else if (m.role === "toolResult") {
				const name = typeof m.toolName === "string" ? m.toolName : "tool";
				const text = content
					.map((c) => (c && typeof c === "object" ? (c as Record<string, unknown>) : undefined))
					.filter((c): c is Record<string, unknown> => !!c && c.type === "text" && typeof c.text === "string")
					.map((c) => c.text as string)
					.join("\n")
					.trim();
				const status = m.isError === true ? "error" : "ok";
				tools.push(`${name} (${status})\n${text || "(no output)"}`);
			}
		}
		if (relayThinking && thinking.length > 0) {
			out.push(`Thinking:\n\`\`\`\n${truncateRelay(thinking.join("\n\n"), RELAY_THINKING_CAP)}\n\`\`\``);
		}
		if (relayToolOutput && tools.length > 0) {
			for (const t of tools.slice(0, RELAY_TOOL_MAX)) {
				out.push(`Tool output:\n\`\`\`\n${truncateRelay(t, RELAY_TOOL_CAP)}\n\`\`\``);
			}
			if (tools.length > RELAY_TOOL_MAX) {
				out.push(`… and ${tools.length - RELAY_TOOL_MAX} more tool call(s) this turn.`);
			}
		}
		return out;
	}

	function collectTelegramFileInfos(messages: TelegramMessage[]): TelegramFileInfo[] {
		const files: TelegramFileInfo[] = [];
		for (const message of messages) {
			if (Array.isArray(message.photo) && message.photo.length > 0) {
				const photo = [...message.photo].sort((a, b) => (a.file_size ?? 0) - (b.file_size ?? 0)).pop();
				if (photo) {
					files.push({
						file_id: photo.file_id,
						fileName: `photo-${message.message_id}.jpg`,
						mimeType: "image/jpeg",
						isImage: true,
					});
				}
			}
			if (message.document) {
				const fileName = message.document.file_name || `document-${message.message_id}${guessExtensionFromMime(message.document.mime_type, "")}`;
				files.push({
					file_id: message.document.file_id,
					fileName,
					mimeType: message.document.mime_type,
					isImage: isImageMimeType(message.document.mime_type),
				});
			}
			if (message.video) {
				const fileName = message.video.file_name || `video-${message.message_id}${guessExtensionFromMime(message.video.mime_type, ".mp4")}`;
				files.push({
					file_id: message.video.file_id,
					fileName,
					mimeType: message.video.mime_type,
					isImage: false,
				});
			}
			if (message.audio) {
				const fileName = message.audio.file_name || `audio-${message.message_id}${guessExtensionFromMime(message.audio.mime_type, ".mp3")}`;
				files.push({
					file_id: message.audio.file_id,
					fileName,
					mimeType: message.audio.mime_type,
					isImage: false,
				});
			}
			if (message.voice) {
				files.push({
					file_id: message.voice.file_id,
					fileName: `voice-${message.message_id}${guessExtensionFromMime(message.voice.mime_type, ".ogg")}`,
					mimeType: message.voice.mime_type,
					isImage: false,
				});
			}
			if (message.animation) {
				const fileName = message.animation.file_name || `animation-${message.message_id}${guessExtensionFromMime(message.animation.mime_type, ".mp4")}`;
				files.push({
					file_id: message.animation.file_id,
					fileName,
					mimeType: message.animation.mime_type,
					isImage: false,
				});
			}
			if (message.sticker) {
				files.push({
					file_id: message.sticker.file_id,
					fileName: `sticker-${message.message_id}.webp`,
					mimeType: "image/webp",
					isImage: true,
				});
			}
		}
		return files;
	}

	async function buildTelegramFiles(messages: TelegramMessage[]): Promise<DownloadedTelegramFile[]> {
		const downloaded: DownloadedTelegramFile[] = [];
		for (const file of collectTelegramFileInfos(messages)) {
			const path = await downloadTelegramFile(file.file_id, file.fileName);
			downloaded.push({ path, fileName: file.fileName, isImage: file.isImage, mimeType: file.mimeType });
		}
		return downloaded;
	}

	async function stopPolling(): Promise<void> {
		stopTypingLoop();
		pollingController?.abort();
		pollingController = undefined;
		await pollingPromise?.catch(() => undefined);
		pollingPromise = undefined;
	}

	function formatTelegramHistoryText(rawText: string, files: DownloadedTelegramFile[]): string {
		let summary = rawText.length > 0 ? rawText : "(no text)";
		if (files.length > 0) {
			summary += `\nAttachments:`;
			for (const file of files) {
				summary += `\n- ${file.path}`;
			}
		}
		return summary;
	}

	async function createTelegramTurn(
		messages: TelegramMessage[],
		historyTurns: PendingTelegramTurn[] = [],
	): Promise<PendingTelegramTurn> {
		const firstMessage = messages[0];
		if (!firstMessage) throw new Error("Missing Telegram message for turn creation");
		const rawText = messages.map((message) => (message.text || message.caption || "").trim()).filter(Boolean).join("\n\n");
		const files = await buildTelegramFiles(messages);
		const content: Array<TextContent | ImageContent> = [];
		let prompt = `${TELEGRAM_PREFIX}`;

		if (historyTurns.length > 0) {
			prompt += `\n\nEarlier Telegram messages arrived after an aborted turn. Treat them as prior user messages, in order:`;
			for (const [index, turn] of historyTurns.entries()) {
				prompt += `\n\n${index + 1}. ${turn.historyText}`;
			}
			prompt += `\n\nCurrent Telegram message:`;
		}

		// Local patch: forward quoted-reply context so "yes, do that" style
		// replies to an earlier message make sense.
		const quotedText = (firstMessage.reply_to_message?.text || firstMessage.reply_to_message?.caption || "").trim();
		if (quotedText) {
			prompt += `\n\nThe user is replying to this earlier message:\n> ${quotedText.slice(0, 1000)}`;
		}

		if (rawText.length > 0) {
			prompt += historyTurns.length > 0 ? `\n${rawText}` : ` ${rawText}`;
		}
		if (files.length > 0) {
			prompt += `\n\nTelegram attachments were saved locally:`;
			for (const file of files) {
				prompt += `\n- ${file.path}`;
			}
		}
		content.push({ type: "text", text: prompt });

		for (const file of files) {
			if (!file.isImage) continue;
			const mediaType = file.mimeType || guessMediaType(file.path);
			if (!mediaType) continue;
			const buffer = await readFile(file.path);
			content.push({
				type: "image",
				data: buffer.toString("base64"),
				mimeType: mediaType,
			});
		}

		return {
			chatId: firstMessage.chat.id,
			replyToMessageId: firstMessage.message_id,
			queuedAttachments: [],
			content,
			historyText: formatTelegramHistoryText(rawText, files),
		};
	}

	async function dispatchAuthorizedTelegramMessages(messages: TelegramMessage[], ctx: ExtensionContext): Promise<void> {
		const firstMessage = messages[0];
		if (!firstMessage) return;
		const rawText = messages.map((message) => (message.text || message.caption || "").trim()).find((text) => text.length > 0) || "";
		const lower = rawText.toLowerCase();

		if (lower === "stop" || lower === "/stop") {
			if (currentAbort) {
				if (queuedTelegramTurns.length > 0) {
					preserveQueuedTurnsAsHistory = true;
				}
				currentAbort();
				updateStatus(ctx);
				await sendTextReply(firstMessage.chat.id, firstMessage.message_id, "Aborted current turn.");
			} else {
				await sendTextReply(firstMessage.chat.id, firstMessage.message_id, "No active turn.");
			}
			return;
		}

		if (lower === "/compact") {
			if (!(await abortAndAwaitIdle(ctx, firstMessage.chat.id, firstMessage.message_id, "Aborting current turn, then compacting\u2026"))) {
				return;
			}
			ctx.compact({
				onComplete: () => {
					void sendTextReply(firstMessage.chat.id, firstMessage.message_id, "Compaction completed.");
				},
				onError: (error) => {
					const message = error instanceof Error ? error.message : String(error);
					void sendTextReply(firstMessage.chat.id, firstMessage.message_id, `Compaction failed: ${message}`);
				},
			});
			await sendTextReply(firstMessage.chat.id, firstMessage.message_id, "Compaction started.");
			return;
		}

		// Local patch (2026-12-07): /new from Telegram. Pi fires session_shutdown
		// for the old extension instance, then session_start (reason "new") for the
		// replacement; the auto-connect patch above re-establishes the bridge there.
		if (lower === "/new") {
			if (!(await abortAndAwaitIdle(ctx, firstMessage.chat.id, firstMessage.message_id, "Aborting current turn, then starting a new session\u2026"))) {
				return;
			}
			await sendTextReply(firstMessage.chat.id, firstMessage.message_id, "Starting a new session\u2026");
			try {
				// Event ctx has no newSession (command-context only): dispatch the
				// wrapper command above, which receives a command ctx. Prompt dispatch
				// runs extension commands immediately with expandPromptTemplates.
				pi.sendUserMessage("/tg-new-session", { expandPromptTemplates: true });
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				await sendTextReply(firstMessage.chat.id, firstMessage.message_id, `New session failed: ${message}`);
			}
			return;
		}

		if (lower === "/sessions" || lower === "/session") {
			// In-tree: list recent bridge sessions, newest first, for /resume.
			let lines: string[];
			try {
				const infos = (await SessionManager.list(ctx.sessionManager.getCwd(), ctx.sessionManager.getSessionDir())).slice(0, SESSION_LIST_LIMIT);
				if (!infos.length) {
					lines = ["No sessions in this directory yet."];
				} else {
					const current = ctx.sessionManager.getSessionFile();
					lines = infos.map((info, index) => {
						const name = info.name || (info.firstMessage || "").slice(0, 40) || "(untitled)";
						const when = info.modified.toISOString().slice(5, 16).replace("T", " ");
						return `${index + 1}. ${name} · ${info.messageCount} msgs · ${when}${info.path === current ? " ← current" : ""}`;
					});
				}
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				await sendTextReply(firstMessage.chat.id, firstMessage.message_id, `Could not list sessions: ${message}`);
				return;
			}
			await sendTextReply(
				firstMessage.chat.id,
				firstMessage.message_id,
				`Recent sessions:\n${lines.join("\n")}\n\nResume with /resume <number>.`,
			);
			return;
		}

		const resumeMatch = lower.match(/^\/resume(?:\s+(\d+))?$/);
		if (resumeMatch) {
			const number = resumeMatch[1];
			if (!number) {
				await sendTextReply(firstMessage.chat.id, firstMessage.message_id, "Usage: /sessions to list, then /resume <number>.");
				return;
			}
			if (!(await abortAndAwaitIdle(ctx, firstMessage.chat.id, firstMessage.message_id, "Aborting current turn, then resuming\u2026"))) {
				return;
			}
			await sendTextReply(firstMessage.chat.id, firstMessage.message_id, `Resuming session ${number}\u2026`);
			lastResumeTarget = { chatId: firstMessage.chat.id, messageId: firstMessage.message_id };
			// Command ctx only: dispatch the wrapper, which has switchSession.
			try {
				pi.sendUserMessage(`/tg-resume ${number}`, { expandPromptTemplates: true });
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				await sendTextReply(firstMessage.chat.id, firstMessage.message_id, `Resume failed: ${message}`);
			}
			return;
		}

		if (lower === "/status") {
			let totalInput = 0;
			let totalOutput = 0;
			let totalCacheRead = 0;
			let totalCacheWrite = 0;
			let totalCost = 0;

			for (const entry of ctx.sessionManager.getEntries()) {
				if (entry.type !== "message" || entry.message.role !== "assistant") continue;
				totalInput += entry.message.usage.input;
				totalOutput += entry.message.usage.output;
				totalCacheRead += entry.message.usage.cacheRead;
				totalCacheWrite += entry.message.usage.cacheWrite;
				totalCost += entry.message.usage.cost.total;
			}

			const usage = ctx.getContextUsage();
			const lines: string[] = [];
			if (ctx.model) {
				lines.push(`Model: ${ctx.model.provider}/${ctx.model.id}`);
			}
			const tokenParts: string[] = [];
			if (totalInput) tokenParts.push(`↑${formatTokens(totalInput)}`);
			if (totalOutput) tokenParts.push(`↓${formatTokens(totalOutput)}`);
			if (totalCacheRead) tokenParts.push(`R${formatTokens(totalCacheRead)}`);
			if (totalCacheWrite) tokenParts.push(`W${formatTokens(totalCacheWrite)}`);
			if (tokenParts.length > 0) {
				lines.push(`Usage: ${tokenParts.join(" ")}`);
			}
			const usingSubscription = ctx.model ? ctx.modelRegistry.isUsingOAuth(ctx.model) : false;
			if (totalCost || usingSubscription) {
				lines.push(`Cost: $${totalCost.toFixed(3)}${usingSubscription ? " (sub)" : ""}`);
			}
			if (usage) {
				const contextWindow = usage.contextWindow ?? ctx.model?.contextWindow ?? 0;
				if (usage.tokens === null || usage.percent === null) {
					// Right after compaction: the window is known, current tokens are not.
					lines.push(`Context: unknown until next response (window ${formatTokens(contextWindow)})`);
				} else {
					const remaining = Math.max(0, contextWindow - usage.tokens);
					lines.push(`Context: ${formatTokens(usage.tokens)} / ${formatTokens(contextWindow)} (${usage.percent.toFixed(1)}%) — ${formatTokens(remaining)} left`);
				}
			} else {
				lines.push("Context: unknown");
			}
			lines.push(`Relays: thinking ${relayThinking ? "on" : "off"} · tool output ${relayToolOutput ? "on" : "off"}`);
			if (lines.length === 0) {
				lines.push("No usage data yet.");
			}
			await sendTextReply(firstMessage.chat.id, firstMessage.message_id, lines.join("\n"));
			return;
		}

		if (lower === "/help" || lower === "/start") {
			await sendTextReply(
				firstMessage.chat.id,
				firstMessage.message_id,
				`Send me a message and I will forward it to pi. Commands: /status, /compact, /new, /sessions, /resume <n>, /thinking, /tools, stop.`,
			);
			// Local patch: no auto-pairing here. Pairing (if ever needed) happens
			// on first contact in handleUpdate; /help must not hand the bridge to
			// whoever types first.
			return;
		}

		if (lower === "/thinking" || lower === "/tools") {
			if (lower === "/thinking") {
				relayThinking = !relayThinking;
				await sendTextReply(
					firstMessage.chat.id,
					firstMessage.message_id,
					relayThinking
						? "Thinking relay ON — the model's thinking will be sent after each reply."
						: "Thinking relay OFF.",
				);
			} else {
				relayToolOutput = !relayToolOutput;
				await sendTextReply(
					firstMessage.chat.id,
					firstMessage.message_id,
					relayToolOutput
						? "Tool output relay ON — tool output will be sent after each reply, in code blocks."
						: "Tool output relay OFF.",
				);
			}
			return;
		}

		const historyTurns = preserveQueuedTurnsAsHistory ? queuedTelegramTurns.splice(0) : [];
		preserveQueuedTurnsAsHistory = false;
		const turn = await createTelegramTurn(messages, historyTurns);
		queuedTelegramTurns.push(turn);
		// Local patch: 👀 on the received message while pi works on it (immediately
		// or from the queue). Fire-and-forget so dispatch isn't delayed.
		void setReaction(firstMessage.chat.id, firstMessage.message_id, REACTION_EYES);
		if (ctx.isIdle() && !activeTelegramTurn) {
			startTypingLoop(ctx, turn.chatId);
			updateStatus(ctx);
			try {
				pi.sendUserMessage(turn.content);
			} catch (error) {
				// pi swallows event-handler errors, so surface dispatch failures in
				// chat instead of silently dropping the message.
				const idx = queuedTelegramTurns.indexOf(turn);
				if (idx >= 0) queuedTelegramTurns.splice(idx, 1);
				stopTypingLoop();
				updateStatus(ctx);
				const message = error instanceof Error ? error.message : String(error);
				await sendTextReply(firstMessage.chat.id, firstMessage.message_id, `Failed to forward message to pi: ${message}`);
			}
		} else {
			// Local patch (2026-12-07): acknowledge queued messages. Previously a
			// message sent mid-turn was queued silently, which felt to the user like
			// the app had blocked input — no reply, no confirmation of anything.
			const position = queuedTelegramTurns.length;
			await sendTextReply(
				firstMessage.chat.id,
				firstMessage.message_id,
				`Queued (position ${position}) — will process after the current reply. Send "stop" to abort the current turn.`,
			);
			updateStatus(ctx);
		}
	}

	async function handleAuthorizedTelegramMessage(message: TelegramMessage, ctx: ExtensionContext): Promise<void> {
		if (message.media_group_id) {
			const key = `${message.chat.id}:${message.media_group_id}`;
			const existing = mediaGroups.get(key) ?? { messages: [] };
			existing.messages.push(message);
			if (existing.flushTimer) clearTimeout(existing.flushTimer);
			existing.flushTimer = setTimeout(() => {
				const state = mediaGroups.get(key);
				mediaGroups.delete(key);
				if (!state) return;
				void dispatchAuthorizedTelegramMessages(state.messages, ctx);
			}, TELEGRAM_MEDIA_GROUP_DEBOUNCE_MS);
			mediaGroups.set(key, existing);
			return;
		}

		await dispatchAuthorizedTelegramMessages([message], ctx);
	}

	async function handleUpdate(update: TelegramUpdate, ctx: ExtensionContext): Promise<void> {
		// Local patch: ignore edits. Re-processing an edited old message as a new
		// turn caused duplicate agent runs.
		const message = update.message;
		if (!message || message.chat.type !== "private" || !message.from || message.from.is_bot) return;

		if (config.allowedUserId === undefined) {
			config.allowedUserId = message.from.id;
			await writeConfig(config);
			updateStatus(ctx);
			await sendTextReply(message.chat.id, message.message_id, "Telegram bridge paired with this account.");
		}

		// Local patch: silently drop unauthorised senders — don't confirm the bot
		// exists to strangers.
		if (message.from.id !== config.allowedUserId) return;

		console.log(`[telegram] message received (${(message.text || message.caption || "media").length} chars)`);
		await handleAuthorizedTelegramMessage(message, ctx);
	}

	async function pollLoop(ctx: ExtensionContext, signal: AbortSignal): Promise<void> {
		if (!config.botToken) return;

		try {
			await callTelegram("deleteWebhook", { drop_pending_updates: false }, { signal });
		} catch {
			// ignore
		}

		if (config.lastUpdateId === undefined) {
			try {
				const updates = await callTelegram<TelegramUpdate[]>("getUpdates", { offset: -1, limit: 1, timeout: 0 }, { signal });
				const last = updates.at(-1);
				if (last) {
					config.lastUpdateId = last.update_id;
					await writeConfig(config);
				}
			} catch {
				// ignore
			}
		}

		while (!signal.aborted) {
			try {
				const updates = await callTelegram<TelegramUpdate[]>(
					"getUpdates",
					{
						offset: config.lastUpdateId !== undefined ? config.lastUpdateId + 1 : undefined,
						limit: 10,
						timeout: 30,
						allowed_updates: ["message"],
					},
					{ signal },
				);
				for (const update of updates) {
					config.lastUpdateId = update.update_id;
					await writeConfig(config);
					await handleUpdate(update, ctx);
				}
			} catch (error) {
				if (signal.aborted) return;
				if (error instanceof DOMException && error.name === "AbortError") return;
				const message = error instanceof Error ? error.message : String(error);
				// Local patch: a 409 means another session is polling with the same
				// token. Retrying every 3s forever just churns; stop loudly instead.
				if (/conflict/i.test(message)) {
					console.error("[telegram] conflict: another process owns this bot token — stopping polling");
					updateStatus(ctx, "conflict: another session owns this bot token");
					return;
				}
				updateStatus(ctx, message);
				await new Promise((resolve) => setTimeout(resolve, 3000));
				updateStatus(ctx);
			}
		}
	}

	async function startPolling(ctx: ExtensionContext): Promise<void> {
		if (!config.botToken || pollingPromise) return;
		console.log(`[telegram] bridge polling started (user ${config.allowedUserId ?? "unpaired"})`);
		pollingController = new AbortController();
		pollingPromise = pollLoop(ctx, pollingController.signal).finally(() => {
			pollingPromise = undefined;
			pollingController = undefined;
			updateStatus(ctx);
		});
		updateStatus(ctx);
		// Local patch: publish the command menu so commands appear in Telegram's
		// native UI. Best effort — failure here must not block the bridge.
		// Push to all three scopes: Telegram resolves menus per scope (chat >
		// private/group > default), and a stale scoped menu from a previous bot
		// process (e.g. Hermes' ~60 commands, 2026-12-12) shadows the default
		// scope. Overwriting each scope keeps DMs on this bridge's list.
		const menuCommands = [
			{ command: "status", description: "Session usage, cost and context" },
			{ command: "compact", description: "Compact the session history" },
			{ command: "new", description: "Start a new session" },
			{ command: "sessions", description: "List recent sessions" },
			{ command: "resume", description: "Resume a session by number" },
			{ command: "stop", description: "Abort the current turn" },
			{ command: "thinking", description: "Toggle: send thinking after each reply" },
			{ command: "tools", description: "Toggle: send tool output after each reply" },
			{ command: "help", description: "Show help" },
		];
		for (const scope of ["default", "all_private_chats", "all_group_chats"]) {
			void callTelegram("setMyCommands", { commands: menuCommands, scope: { type: scope } }).catch(
				() => undefined,
			);
		}
	}

	pi.registerTool({
		name: "telegram_attach",
		label: "Telegram Attach",
		description: "Queue one or more local files to be sent with the next Telegram reply.",
		promptSnippet: "Queue local files to be sent with the next Telegram reply.",
		promptGuidelines: [
			"When handling a [telegram] message and the user asked for a file or generated artifact, call telegram_attach with the local path instead of only mentioning the path in text.",
		],
		parameters: Type.Object({
			paths: Type.Array(Type.String({ description: "Local file path to attach" }), { minItems: 1, maxItems: MAX_ATTACHMENTS_PER_TURN }),
		}),
		async execute(_toolCallId, params) {
			if (!activeTelegramTurn) {
				throw new Error("telegram_attach can only be used while replying to an active Telegram turn");
			}
			const added: string[] = [];
			for (const inputPath of params.paths) {
				const stats = await stat(inputPath);
				if (!stats.isFile()) {
					throw new Error(`Not a file: ${inputPath}`);
				}
				if (activeTelegramTurn.queuedAttachments.length >= MAX_ATTACHMENTS_PER_TURN) {
					throw new Error(`Attachment limit reached (${MAX_ATTACHMENTS_PER_TURN})`);
				}
				activeTelegramTurn.queuedAttachments.push({ path: inputPath, fileName: basename(inputPath) });
				added.push(inputPath);
			}
			return {
				content: [{ type: "text", text: `Queued ${added.length} Telegram attachment(s).` }],
				details: { paths: added },
			};
		},
	});

	// In-tree: telegram-setup/connect/disconnect removed — config is owned by
	// pi-web's settings page (piweb.yaml), and the session is headless.
	pi.registerCommand("telegram-status", {
		description: "Show Telegram bridge status",
		handler: async (_args, ctx) => {
			const status = [
				`bot: ${config.botUsername ? `@${config.botUsername}` : "not configured"}`,
				`allowed user: ${config.allowedUserId ?? "not paired"}`,
				`polling: ${pollingPromise ? "running" : "stopped"}`,
				`active telegram turn: ${activeTelegramTurn ? "yes" : "no"}`,
				`queued telegram turns: ${queuedTelegramTurns.length}`,
			];
			ctx.ui.notify(status.join(" | "), "info");
		},
	});

	// Local patch (2026-12-07): wrapper so Telegram /new can start a fresh session.
	// Command handlers receive a command ctx, which (unlike event ctx) has newSession.
	pi.registerCommand("tg-new-session", {
		description: "Start a new session (bridge internal)",
		handler: async (_args, ctx) => {
			await ctx.newSession();
		},
	});

	// In-tree: wrapper so Telegram /resume <n> can switch sessions. Runs with a
	// command ctx (switchSession available). Refuses targets pi-web has open in a
	// web tab (ledger) — two writers on one session file is the corruption hazard.
	pi.registerCommand("tg-resume", {
		description: "Resume a listed session (bridge internal)",
		handler: async (args, ctx) => {
			const number = parseInt(String(args ?? "").trim(), 10);
			const replyTo = lastResumeTarget;
			const say = async (text: string) => {
				if (replyTo) await sendTextReply(replyTo.chatId, replyTo.messageId, text);
			};
			let infos;
			try {
				infos = (await SessionManager.list(ctx.sessionManager.getCwd(), ctx.sessionManager.getSessionDir())).slice(0, SESSION_LIST_LIMIT);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				await say(`Could not list sessions: ${message}`);
				return;
			}
			if (!Number.isInteger(number) || number < 1 || number > infos.length) {
				await say(`No session number ${args}. Send /sessions to see the list.`);
				return;
			}
			const target = infos[number - 1];
			if (target.path === ctx.sessionManager.getSessionFile()) {
				await say("Already on that session.");
				return;
			}
			const ledger = readOpenLedger();
			if (ledger[target.path]) {
				await say("That session is open in the web UI — close it there first, then try again.");
				return;
			}
			const name = target.name || (target.firstMessage || "").slice(0, 40) || "(untitled)";
			try {
				const result = await ctx.switchSession(target.path);
				await say(result?.cancelled ? "Resume cancelled." : `Resumed: ${name}`);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				await say(`Resume failed: ${message}`);
			}
		},
	});

	pi.on("session_start", async (_event, ctx) => {
		config = await readConfig();
		await mkdir(TEMP_DIR, { recursive: true });
		// In-tree: name the session so it is identifiable in the TUI session
		// picker and the pi-web sidebar (unnamed only; resumes keep their name).
		if (!ctx.sessionManager.getSessionName()) {
			try {
				const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
				pi.setSessionName(`telegram-${stamp}`);
			} catch { /* naming is best-effort */ }
		}
		// Local patch: sweep inbound attachments older than the retention window,
		// and orphaned session files beyond the retention count.
		void sweepTempDirectory();
		void sweepOldSessions(ctx.sessionManager.getSessionDir(), ctx.sessionManager.getSessionFile(), config.sessionRetentionCount ?? 10);
		updateStatus(ctx);
		// Local patch (2026-12-07): auto-connect when configured, so headless
		// resident sessions (systemd/tmux) pick the bridge up without /telegram-connect.
		if (config.botToken && config.allowedUserId !== undefined && !pollingPromise) {
			try {
				await startPolling(ctx);
			} catch (err) {
				updateStatus(ctx, err instanceof Error ? err.message : String(err));
				return;
			}
			updateStatus(ctx);
		}
	});

	pi.on("session_shutdown", async (_event, _ctx) => {
		queuedTelegramTurns = [];
		for (const state of mediaGroups.values()) {
			if (state.flushTimer) clearTimeout(state.flushTimer);
		}
		mediaGroups.clear();
		if (activeTelegramTurn) {
			await clearPreview(activeTelegramTurn.chatId);
		}
		activeTelegramTurn = undefined;
		currentAbort = undefined;
		preserveQueuedTurnsAsHistory = false;
		await stopPolling();
	});

	pi.on("before_agent_start", async (event) => {
		const suffix = isTelegramPrompt(event.prompt)
			? `${SYSTEM_PROMPT_SUFFIX}\n- The current user message came from Telegram.`
			: SYSTEM_PROMPT_SUFFIX;
		return {
			systemPrompt: event.systemPrompt + suffix,
		};
	});

	pi.on("agent_start", async (_event, ctx) => {
		currentAbort = () => ctx.abort();
		if (!activeTelegramTurn && queuedTelegramTurns.length > 0) {
			const nextTurn = queuedTelegramTurns.shift();
			if (nextTurn) {
				activeTelegramTurn = { ...nextTurn };
				previewState = { replyToMessageId: nextTurn.replyToMessageId, pendingText: "", lastSentText: "" };
				startTypingLoop(ctx);
			}
		}
		updateStatus(ctx);
	});

	pi.on("message_start", async (event, ctx) => {
		if (!activeTelegramTurn || !isAssistantMessage(event.message)) return;
		if (previewState && (previewState.pendingText.trim().length > 0 || previewState.lastSentText.trim().length > 0)) {
			// Local patch (2026-12-07): don't let a failed finalize of the previous
			// message block (or corrupt) the new message's preview state.
			try {
				await finalizePreview(activeTelegramTurn.chatId);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				updateStatus(ctx, `finalize failed: ${message}`);
			}
		}
		previewState = { replyToMessageId: activeTelegramTurn.replyToMessageId, pendingText: "", lastSentText: "" };
	});

	pi.on("message_update", async (event, _ctx) => {
		if (!activeTelegramTurn || !isAssistantMessage(event.message)) return;
		if (!previewState) {
			previewState = { replyToMessageId: activeTelegramTurn.replyToMessageId, pendingText: "", lastSentText: "" };
		}
		previewState.pendingText = getMessageText(event.message);
		schedulePreviewFlush(activeTelegramTurn.chatId);
	});

	pi.on("agent_end", async (event, ctx) => {
		const turn = activeTelegramTurn;
		currentAbort = undefined;
		stopTypingLoop();
		activeTelegramTurn = undefined;
		updateStatus(ctx);
		if (!turn) return;
		if (queuedTelegramTurns.length === 0) {
			// Let the "typing…" indicator expire before the final reply lands, so
			// it doesn't appear as if the agent is still working afterwards.
			await waitForTypingIndicatorToExpire();
		}

		const assistant = extractAssistantText(event.messages);
		if (assistant.stopReason === "aborted") {
			await clearPreview(turn.chatId);
			// Local patch: don't leave a stale 👀 on a turn that was stopped.
			await setReaction(turn.chatId, turn.replyToMessageId);
			return;
		}
		if (assistant.stopReason === "error") {
			await clearPreview(turn.chatId);
			await sendTextReply(turn.chatId, turn.replyToMessageId, assistant.errorMessage || "Telegram bridge: pi failed while processing the request.");
			// Local patch: the error reply landed; clear 👀 rather than leave it
			// looking like the turn is still in progress.
			await setReaction(turn.chatId, turn.replyToMessageId);
			// Local patch: don't strand queued messages after a failed turn — try the
			// next one so the queue drains instead of hanging forever.
			if (queuedTelegramTurns.length > 0 && !preserveQueuedTurnsAsHistory) {
				dispatchNextQueuedTurn(ctx);
			}
			return;
		}

		const finalText = assistant.text;
		if (previewState) {
			previewState.pendingText = finalText ?? previewState.pendingText;
		}

		// Local patch (2026-12-07): never lose the final reply. If delivery fails
		// despite callTelegram retries, say so in chat instead of vanishing.
		try {
			if (finalText && finalText.length <= MAX_MESSAGE_LENGTH) {
				const finalized = await finalizePreview(turn.chatId);
				if (!finalized && turn.queuedAttachments.length > 0 && !finalText) {
					await sendTextReply(turn.chatId, turn.replyToMessageId, "Attached requested file(s).");
				}
			} else {
				await clearPreview(turn.chatId);
				if (finalText) {
					await sendTextReply(turn.chatId, turn.replyToMessageId, finalText);
				} else if (turn.queuedAttachments.length > 0) {
					await sendTextReply(turn.chatId, turn.replyToMessageId, "Attached requested file(s).");
				}
			}
			// Local patch: 👍 on the received message now that the reply delivered.
			await setReaction(turn.chatId, turn.replyToMessageId, REACTION_THUMBS_UP);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			console.error(`[telegram] reply delivery failed: ${message}`);
			updateStatus(ctx, `reply delivery failed: ${message}`);
			if (finalText) {
				try {
					await sendTextReply(turn.chatId, turn.replyToMessageId, finalText);
				} catch {
					// Last resort failed too; nothing more we can do from here.
				}
			}
		}

		await sendQueuedAttachments(turn);

		// /thinking and /tools relay: extras after the main reply. Delivery
		// failures are logged, never fatal to the turn.
		if (relayThinking || relayToolOutput) {
			try {
				for (const extra of buildRelayMessages(event.messages)) {
					await sendTextReply(turn.chatId, 0, extra);
				}
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				console.error(`[telegram] relay delivery failed: ${message}`);
			}
		}

		if (queuedTelegramTurns.length > 0 && !preserveQueuedTurnsAsHistory) {
			dispatchNextQueuedTurn(ctx);
		}
	});
}
