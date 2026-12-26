import { shell } from "electron";
import { EXTERNAL_LINKS } from "./shared/external-links.mjs";

export function createUpdater({ app, onState }) {
  const managed = process.env.LINGTU_MANAGED_MODULE === "1";
  const state = {
    currentVersion: app.getVersion(),
    availableVersion: "",
    credentialAvailable: false,
    status: managed ? "managed" : "manual",
    message: managed ? "请从工作台更新" : "从私有仓库下载新版本"
  };

  async function check() {
    if (managed) return state;
    await shell.openExternal(EXTERNAL_LINKS.releases);
    return state;
  }

  function initialize() {
    onState(state);
    return state;
  }

  function install() {
    throw new Error(state.message);
  }

  return { check, getState: () => state, initialize, install };
}
