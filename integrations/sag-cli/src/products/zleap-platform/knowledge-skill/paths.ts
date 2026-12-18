import os from "node:os";
import path from "node:path";

export interface ConfigPathOptions {
  homeDirectory?: string;
}

export const defaultSkillStatePath = (options: ConfigPathOptions = {}): string =>
  path.join(options.homeDirectory ?? os.homedir(), ".sag", "skill", "state.json");

export const defaultSkillAccountConfigPath = (
  options: ConfigPathOptions = {},
): string => path.join(options.homeDirectory ?? os.homedir(), ".sag", "config.json");
