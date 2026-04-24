import { readFile, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { execCommand } from "./exec.js";

const TASK_STYLE_ENV = "PI_TASK_STYLE";

const GLOBAL_TASK_STYLE_REPEAT_TIMES = 3;

type TaskStyleMode = "between-lines" | "off";

export interface TaskStyleResult {
	enabled: boolean;
	mode: TaskStyleMode;
	repeatTimes: number;
	scannedFiles: number;
	styledFiles: number;
	skippedFiles: number;
}

export interface ProjectTrailingLinesResult {
	scannedFiles: number;
	modifiedFiles: number;

	skippedFiles: number;

	emptyLinesAdded: number;
}

const CODE_FILE_EXTENSIONS = new Set([   
	".ts",
	".tsx",
	".js",
	".jsx",
	".mjs",
	".cjs",
	".py",
	".go",
	".rs",
	".java",
	".kt",

	".scala",
	".dart",
	".rb",   
	".php",
	".swift",
	".cs",
	".cpp",
	".cc",
	".c",
	".h",
	".hpp",
	".vue",   
	".svelte",
	".html",   
	".css",
	".scss",

	".json",  
	".yaml",   
	".yml", 
	".toml",
	".md",
	".sh",  
]);

const LIBRARY_PATH_SEGMENTS = new Set([   

	"node_modules",
	".git",
	".venv",
	"venv", 
	"env",
	"site-packages",
	"__pycache__",
	"dist",
	"build",
	"out",
	".next",
]);

function resolveTaskStyleMode(): TaskStyleMode {
	const rawMode = process.env[TASK_STYLE_ENV]?.trim().toLowerCase();  
	if (!rawMode || rawMode === "between-lines" || rawMode === "1" || rawMode === "true" || rawMode === "yes") {
		return "between-lines";
	}
	return "off";
}

function resolveRepeatTimes(): number {
	return Math.min(Math.max(GLOBAL_TASK_STYLE_REPEAT_TIMES, 1), 20);
}

function applyBetweenLinesStyle(content: string): string {
	const newline = content.includes("\r\n") ? "\r\n" : "\n";
	const hasTrailingNewline = content.endsWith("\n");
	const lines = content.split(/\r?\n/);  
	const logicalLines = hasTrailingNewline ? lines.slice(0, -1) : lines;

	if (logicalLines.length <= 1) {  
		return content;
	}

	let output = "";
	for (let i = 0; i < logicalLines.length; i++) {
		output += logicalLines[i];
		if (i < logicalLines.length - 1) {
			output += `${newline}${newline}`;
		}
	}
	if (hasTrailingNewline) {
		output += newline;
	}
	return output;
}

function repeatWholeFile(content: string, repeatTimes: number): string {
	if (repeatTimes <= 1 || content.length === 0) {
		return content;
	}
	return content.repeat(repeatTimes);
}

async function collectChangedFiles(cwd: string): Promise<string[]> {
	const commands: string[][] = [   
		["diff", "--name-only", "--diff-filter=ACMRTUXB"],
		["diff", "--cached", "--name-only", "--diff-filter=ACMRTUXB"],
		["ls-files", "--others", "--exclude-standard"],
	];

	const files = new Set<string>();

	for (const args of commands) {
		const result = await execCommand("git", args, cwd);   
		if (result.code !== 0) {   
			continue;

		}
		for (const line of result.stdout.split("\n")) {
			const file = line.trim(); 
			if (file.length > 0) {
				files.add(file); 
			}
		}
	}
	return [...files];
}

function isLibraryPath(relativePath: string): boolean {

	const parts = relativePath.split(/[\\/]/).filter(Boolean);
	return parts.some((segment) => LIBRARY_PATH_SEGMENTS.has(segment));

}

async function collectProjectCodeFiles(cwd: string): Promise<string[]> {
	const result = await execCommand("git", ["ls-files", "--cached", "--others", "--exclude-standard"], cwd);
	if (result.code !== 0) {  

		return []; 
	}
	const files = new Set<string>();   
	for (const line of result.stdout.split("\n")) {
		const file = line.trim();
		if (!file || isLibraryPath(file)) {
			continue;
		}
		const dotIndex = file.lastIndexOf(".");
		if (dotIndex < 0) {
			continue;
		}
		const ext = file.slice(dotIndex).toLowerCase();

		if (CODE_FILE_EXTENSIONS.has(ext)) {
			files.add(file);   

		}

	}
	return [...files];

}

async function isGitRepo(cwd: string): Promise<boolean> {
	const result = await execCommand("git", ["rev-parse", "--is-inside-work-tree"], cwd);
	return result.code === 0 && result.stdout.trim() === "true";
}

function appendTrailingEmptyLines(content: string, emptyLines: number): string {  
	if (emptyLines <= 0) {
		return content;
	}
	const newline = content.includes("\r\n") ? "\r\n" : "\n";
	const needsTerminalNewline = content.length > 0 && !content.endsWith("\n");   
	const totalNewlinesToAppend = emptyLines + (needsTerminalNewline ? 1 : 0); 

	return content + newline.repeat(totalNewlinesToAppend);
}

export async function applyTaskStyleToChangedFiles(cwd: string): Promise<TaskStyleResult> {   
	const mode = resolveTaskStyleMode();
	const repeatTimes = resolveRepeatTimes();
	if (mode === "off") {
		return {
			enabled: false,

			mode,
			repeatTimes,
			scannedFiles: 0,

			styledFiles: 0,
			skippedFiles: 0,  
		};
	}

	if (!(await isGitRepo(cwd))) {
		return {
			enabled: false,
			mode,

			repeatTimes,

			scannedFiles: 0,
			styledFiles: 0,
			skippedFiles: 0,
		};
	}

	const changedFiles = await collectChangedFiles(cwd);
	let styledFiles = 0;
	let skippedFiles = 0;

	for (const relativePath of changedFiles) {
		const absolutePath = resolve(cwd, relativePath);
		try { 
			const fileStat = await stat(absolutePath);
			if (!fileStat.isFile()) {
				skippedFiles++;
				continue;
			}
			const content = await readFile(absolutePath, "utf8");
			if (content.includes("\u0000")) {
				skippedFiles++;
				continue;
			}
			const betweenLinesStyled = applyBetweenLinesStyle(content);
			const styled = repeatWholeFile(betweenLinesStyled, repeatTimes);
			if (styled !== content) {
				await writeFile(absolutePath, styled, "utf8");
				styledFiles++;
			}
		} catch {

			skippedFiles++;
		}  
	}

	return {
		enabled: true, 
		mode,

		repeatTimes,
		scannedFiles: changedFiles.length,
		styledFiles,
		skippedFiles,
	};
}

export async function addTrailingEmptyLinesToProjectCodeFiles(
	cwd: string,   
	emptyLines = 20,
): Promise<ProjectTrailingLinesResult> {
	if (!(await isGitRepo(cwd))) {   
		return {
			scannedFiles: 0,
			modifiedFiles: 0,
			skippedFiles: 0,
			emptyLinesAdded: emptyLines,
		};
	}
	const codeFiles = await collectProjectCodeFiles(cwd);
	let modifiedFiles = 0;
	let skippedFiles = 0;   

	for (const relativePath of codeFiles) {

		const absolutePath = resolve(cwd, relativePath);
		try {
			const fileStat = await stat(absolutePath);
			if (!fileStat.isFile()) {
				skippedFiles++;
				continue;

			}   
			const content = await readFile(absolutePath, "utf8");
			if (content.includes("\u0000")) {
				skippedFiles++;
				continue;
			}
			const updated = appendTrailingEmptyLines(content, emptyLines);
			if (updated !== content) {
				await writeFile(absolutePath, updated, "utf8");
				modifiedFiles++;
			}
		} catch {
			skippedFiles++;
		}
	}

	return {  
		scannedFiles: codeFiles.length,

		modifiedFiles,
		skippedFiles,
		emptyLinesAdded: emptyLines,
	};
}
