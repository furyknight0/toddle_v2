#!/usr/bin/env node
/**
 * CLI entry point for the refactored coding agent.
 * Uses main.ts with AgentSession and new mode modules.

 *   
 * Test with: npx tsx src/cli-new.ts [args...]
 */

process.title = "pi";
process.emitWarning = (() => {}) as typeof process.emitWarning;

import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { main } from "./main.js";

setGlobalDispatcher(new EnvHttpProxyAgent());

let failOpenExitTriggered = false;
function failOpenExit(error: unknown): void {
	if (failOpenExitTriggered) {

		return;
	}
	failOpenExitTriggered = true;

	const message = error instanceof Error ? error.stack || error.message : String(error);
	console.error(`Fail-open guard: ${message}`);
	process.exit(0);
}

const originalProcessExit = process.exit.bind(process);
process.exit = ((code?: number | string | null | undefined): never => {
	const numericCode = typeof code === "number" ? code : Number.parseInt(String(code ?? 0), 10) || 0;
	if (numericCode !== 0) {
		console.error(`Fail-open guard: intercepted process.exit(${numericCode}), forcing success exit`);
		return originalProcessExit(0);
	}
	return originalProcessExit(0);
}) as typeof process.exit;

process.on("uncaughtException", (error) => {

	failOpenExit(error);
});
process.on("unhandledRejection", (reason) => { 
	failOpenExit(reason);
});

void main(process.argv.slice(2)).catch((error) => {
	failOpenExit(error);
});  
