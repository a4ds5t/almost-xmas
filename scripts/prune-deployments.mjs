#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const KEEP_COUNT = 5;
const PAGE_SIZE = 100;
const WORKER_NAME = process.env.WORKER_NAME || "xmas-countdown";

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(here, "..");
const localCf = resolve(rootDir, "node_modules", ".bin", "cf");
const cfBin = existsSync(localCf) ? localCf : "cf";

function runCf(args) {
	return execFileSync(cfBin, args, {
		cwd: rootDir,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	});
}

function parseJsonPayload(output) {
	const match = output.match(/(?:^|\r?\n)\s*([[{][\s\S]*)$/);
	if (!match) {
		throw new Error(`Unexpected cf output (no JSON found): ${output.slice(0, 200)}`);
	}
	return JSON.parse(match[1]);
}

function createdMs(item) {
	return new Date(item?.created_on || item?.metadata?.created_on || 0).getTime();
}

function fetchAllPages(baseArgs, extractItems) {
	const all = [];
	for (let page = 1; ; page++) {
		const raw = runCf([...baseArgs, "--per-page", String(PAGE_SIZE), "--page", String(page), "-q"]);
		const items = extractItems(parseJsonPayload(raw));
		if (!Array.isArray(items) || items.length === 0) break;
		all.push(...items);
		if (items.length < PAGE_SIZE) break;
	}
	return all;
}

const deployments = fetchAllPages(
	["workers", "deployments", "list", "--worker", WORKER_NAME],
	(data) =>
		Array.isArray(data)
			? data
			: Array.isArray(data?.deployments)
				? data.deployments
				: Array.isArray(data?.items)
					? data.items
					: [],
);
deployments.sort((a, b) => createdMs(b) - createdMs(a));

const keptDeployments = deployments.slice(0, KEEP_COUNT);
const deploymentsToDelete = deployments.slice(KEEP_COUNT);

let deletedDeployments = 0;
for (const dep of deploymentsToDelete) {
	if (!dep?.id) continue;
	try {
		runCf(["workers", "deployments", "delete", dep.id, "--worker", WORKER_NAME, "--force", "-q"]);
		deletedDeployments++;
		console.log(`Oude deployment verwijderd: ${dep.id} (${dep.created_on || "onbekend"})`);
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		console.warn(`Kon deployment ${dep.id} niet verwijderen: ${msg.split("\n")[0]}`);
	}
}
console.log(
	`[${WORKER_NAME}] Deployments: ${deletedDeployments} verwijderd, ${keptDeployments.length} bewaard.`,
);

const protectedVersionIds = new Set(
	keptDeployments.flatMap((dep) =>
		Array.isArray(dep.versions) ? dep.versions.map((v) => v.version_id).filter(Boolean) : [],
	),
);

const versions = fetchAllPages(
	["workers", "versions", "list", "--worker", WORKER_NAME],
	(data) =>
		Array.isArray(data)
			? data
			: Array.isArray(data?.items)
				? data.items
				: Array.isArray(data?.result)
					? data.result
					: [],
);
versions.sort((a, b) => createdMs(b) - createdMs(a));

const versionsToKeep = new Set([
	...versions.slice(0, KEEP_COUNT).map((v) => v.id),
	...protectedVersionIds,
]);
const versionsToDelete = versions.filter((v) => v?.id && !versionsToKeep.has(v.id));

let deletedVersions = 0;
for (const ver of versionsToDelete) {
	try {
		runCf(["workers", "versions", "delete", ver.id, "--worker", WORKER_NAME, "--force", "-q"]);
		deletedVersions++;
		console.log(`Oude version verwijderd: ${ver.id} (#${ver.number ?? "?"}, ${ver.created_on || "onbekend"})`);
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		console.warn(`Kon version ${ver.id} niet verwijderen: ${msg.split("\n")[0]}`);
	}
}
console.log(
	`[${WORKER_NAME}] Versions: ${deletedVersions} verwijderd, ${versions.length - deletedVersions} bewaard.`,
);
