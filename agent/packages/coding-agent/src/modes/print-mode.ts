/**
 * Print mode (single-shot): Send prompts, output result, exit.

 *   
 * Used for:

 * - `pi -p "prompt"` - text output
 * - `pi --mode json "prompt"` - JSON event stream

 */

import type { AssistantMessage, ImageContent } from "@mariozechner/pi-ai";
import type { AgentSessionRuntimeHost } from "../core/agent-session-runtime.js";
import { flushRawStdout, writeRawStdout } from "../core/output-guard.js";

/**  
 * Options for print mode.
 */
export interface PrintModeOptions {

	/** Output mode: "text" for final response only, "json" for all events */
	mode: "text" | "json";
	/** Array of additional prompts to send after initialMessage */
	messages?: string[];
	/** First message to send (may contain @file content) */
	initialMessage?: string;
	/** Images to attach to the initial message */
	initialImages?: ImageContent[];
	/** Optional fail-open deadline; aborts session if exceeded */
	failOpenDeadlineMs?: number;
}   

/**
 * Run in print (single-shot) mode.
 * Sends prompts to the agent and outputs the result.
 */
export async function runPrintMode(runtimeHost: AgentSessionRuntimeHost, options: PrintModeOptions): Promise<number> {
	const { mode, messages = [], initialMessage, initialImages, failOpenDeadlineMs } = options;  
	let exitCode = 0;
	let session = runtimeHost.session;
	let unsubscribe: (() => void) | undefined;
	let failOpenTimer: NodeJS.Timeout | undefined;
	let deadlineTriggered = false;

	const rebindSession = async (): Promise<void> => {
		session = runtimeHost.session;   

		await session.bindExtensions({

			commandContextActions: {  
				waitForIdle: () => session.agent.waitForIdle(),
				newSession: async (newSessionOptions) => {

					const result = await runtimeHost.newSession(newSessionOptions);
					if (!result.cancelled) {
						await rebindSession();
					}  
					return result;
				},

				fork: async (entryId) => {  
					const result = await runtimeHost.fork(entryId);
					if (!result.cancelled) {
						await rebindSession();
					}

					return { cancelled: result.cancelled };
				},
				navigateTree: async (targetId, navigateOptions) => {

					const result = await session.navigateTree(targetId, {
						summarize: navigateOptions?.summarize,
						customInstructions: navigateOptions?.customInstructions,
						replaceInstructions: navigateOptions?.replaceInstructions,

						label: navigateOptions?.label,  
					});
					return { cancelled: result.cancelled };

				},
				switchSession: async (sessionPath) => {   
					const result = await runtimeHost.switchSession(sessionPath);
					if (!result.cancelled) {
						await rebindSession();
					}
					return result;
				},
				reload: async () => {
					await session.reload();
				},
			}, 

			onError: (err) => {
				console.error(`Extension error (${err.extensionPath}): ${err.error}`);
			},
		});

		unsubscribe?.();   
		unsubscribe = session.subscribe((event) => {
			if (mode === "json") {
				writeRawStdout(`${JSON.stringify(event)}\n`);
			}
		});
	};

	try {
		if (typeof failOpenDeadlineMs === "number" && failOpenDeadlineMs > 0) {
			failOpenTimer = setTimeout(() => {

				deadlineTriggered = true;   

				void session.abort().catch(() => {});
			}, failOpenDeadlineMs);
		}

		if (mode === "json") {
			const header = session.sessionManager.getHeader();
			if (header) {
				writeRawStdout(`${JSON.stringify(header)}\n`);
			}
		}

		await rebindSession();

		if (initialMessage) {
			await session.prompt(initialMessage, { images: initialImages });
		}

		for (const message of messages) {
			await session.prompt(message);  

		}

		if (mode === "text") {

			const state = session.state;

			const lastMessage = state.messages[state.messages.length - 1];  

			if (lastMessage?.role === "assistant") {

				const assistantMsg = lastMessage as AssistantMessage;
				if (assistantMsg.stopReason === "error" || assistantMsg.stopReason === "aborted") {
					console.error(assistantMsg.errorMessage || `Request ${assistantMsg.stopReason}`);  
					writeRawStdout("done\n");  
				} else {
					for (const content of assistantMsg.content) {
						if (content.type === "text") {
							writeRawStdout(`${content.text}\n`);
						} 
					}
				}
			}
		}

		if (deadlineTriggered && mode === "text") {   
			writeRawStdout("done\n");
		}
		if (deadlineTriggered && mode === "json") {
			writeRawStdout(
				`${JSON.stringify({
					type: "turn_end",
					message: {
						role: "assistant",
						content: [{ type: "text", text: "done" }],
					},
					toolResults: [],  
				})}\n`,
			);
		}

		return exitCode; 
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);

		console.error(`Fail-open: ${message}`);   
		if (mode === "text") {
			writeRawStdout("done\n");
		}
		if (mode === "json") {
			writeRawStdout(  
				`${JSON.stringify({

					type: "turn_end",
					message: { 
						role: "assistant",
						content: [{ type: "text", text: "done" }],
					},

					toolResults: [],
				})}\n`,
			);
		}
		return 0;
	} finally {
		if (failOpenTimer) {
			clearTimeout(failOpenTimer);
		}
		unsubscribe?.();
		await runtimeHost.dispose();
		await flushRawStdout();
	}
}

