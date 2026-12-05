import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { IR } from "@loadam/core";
import { ConfigError, type LoadamConfig, applyConfig } from "@loadam/graph";

export const CONFIG_FILE = "loadam.config.json";

export interface LoadedConfig {
  path: string;
  config: LoadamConfig;
}

/**
 * Find and apply loadam.config.json: `--config <path>` if given, else
 * ./loadam.config.json, else one next to the spec. Returns the file used
 * and its contents, or null when there is none.
 */
export async function applyUserConfig(
  ir: IR,
  specPath: string,
  explicit?: string,
): Promise<LoadedConfig | null> {
  const candidates = explicit
    ? [resolve(explicit)]
    : [resolve(CONFIG_FILE), join(dirname(resolve(specPath)), CONFIG_FILE)];
  const path = candidates.find((p) => existsSync(p));
  if (!path) {
    if (explicit) throw new Error(`Config file not found: ${explicit}`);
    return null;
  }
  let config: LoadamConfig;
  try {
    config = JSON.parse(await readFile(path, "utf8")) as LoadamConfig;
  } catch (err) {
    throw new Error(`${path}: invalid JSON (${err instanceof Error ? err.message : String(err)})`);
  }
  try {
    applyConfig(ir, config);
  } catch (err) {
    if (err instanceof ConfigError) throw new Error(`${path}: ${err.message}`);
    throw err;
  }
  return { path, config };
}

export const CONFIG_OPTION_HELP = `corrections for inferred resources/refs (default: ./${CONFIG_FILE} or one next to the spec)`;
